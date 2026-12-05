// Package appcfg 把 app 的配置集中到 ~/.boss 下的文件里：
// 提供商、设置、以及交给 pi 的 .pi/ 目录（models.json / mcp.json / skills / sessions）。
// SQLite 只放数据（岗位、简历、会话元信息）。
package appcfg

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"bossapp/internal/store"
)

// Paths 是 ~/.boss 下的全部位置。
type Paths struct {
	Root          string
	Providers     string
	Settings      string
	PiDir         string
	ModelsJSON    string
	MCPJSON       string
	SkillsDir     string
	SessionsDir   string
	Conversations string
}

// Resolve 返回 ~/.boss 的布局，并把目录建好。
func Resolve() (Paths, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Paths{}, err
	}
	root := filepath.Join(home, ".boss")
	piDir := filepath.Join(root, ".pi")

	paths := Paths{
		Root:          root,
		Providers:     filepath.Join(root, "providers.json"),
		Settings:      filepath.Join(root, "settings.json"),
		PiDir:         piDir,
		ModelsJSON:    filepath.Join(piDir, "models.json"),
		MCPJSON:       filepath.Join(piDir, "mcp.json"),
		SkillsDir:     filepath.Join(piDir, "skills"),
		SessionsDir:   filepath.Join(piDir, "sessions"),
		Conversations: filepath.Join(root, "conversations"),
	}

	for _, dir := range []string{root, piDir, paths.SkillsDir, paths.SessionsDir, paths.Conversations} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return Paths{}, err
		}
	}

	// 首次启动把默认设置落到 settings.json，方便用户直接编辑；
	// 老文件缺少新字段时补齐（例如 theme）
	store := NewProviderStore(paths)
	if _, err := os.Stat(paths.Settings); os.IsNotExist(err) {
		if err := store.SaveSettings(defaultSettings); err != nil {
			return Paths{}, err
		}
	} else if current := store.LoadSettings(); current.Theme == "" {
		current.Theme = "auto"
		if err := store.SaveSettings(current); err != nil {
			return Paths{}, err
		}
	}
	return paths, nil
}

// ProviderStore 是提供商的唯一入口：读写 providers.json，同时生成 models.json。
type ProviderStore struct {
	paths Paths
}

func NewProviderStore(paths Paths) *ProviderStore { return &ProviderStore{paths: paths} }

func (p *ProviderStore) Paths() Paths { return p.paths }

func (p *ProviderStore) ListProviders() ([]store.Provider, error) {
	raw, err := os.ReadFile(p.paths.Providers)
	if err != nil {
		if os.IsNotExist(err) {
			return []store.Provider{}, nil
		}
		return nil, err
	}

	var list []store.Provider
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	return list, nil
}

func (p *ProviderStore) save(list []store.Provider) error {
	encoded, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(p.paths.Providers, append(encoded, '\n'), 0o600); err != nil {
		return err
	}
	return p.WriteModels(list)
}

func (p *ProviderStore) UpsertProvider(provider store.Provider) (store.Provider, error) {
	list, err := p.ListProviders()
	if err != nil {
		return provider, err
	}
	if provider.ID == "" {
		provider.ID = newID()
	}
	replaced := false
	for i := range list {
		if list[i].ID == provider.ID {
			list[i] = provider
			replaced = true
			break
		}
	}
	if !replaced {
		list = append([]store.Provider{provider}, list...)
	}
	return provider, p.save(list)
}

func (p *ProviderStore) DeleteProvider(id string) error {
	list, err := p.ListProviders()
	if err != nil {
		return err
	}
	kept := make([]store.Provider, 0, len(list))
	for _, provider := range list {
		if provider.ID != id {
			kept = append(kept, provider)
		}
	}
	return p.save(kept)
}

// DefaultModel 返回最近保存、且选了默认模型的提供商配置。
func (p *ProviderStore) DefaultModel() (store.Provider, bool) {
	list, err := p.ListProviders()
	if err != nil {
		return store.Provider{}, false
	}
	for _, provider := range list {
		if provider.DefaultModel != "" {
			return provider, true
		}
	}
	return store.Provider{}, false
}

// WriteModels 生成 pi 的 ~/.boss/.pi/models.json。
func (p *ProviderStore) WriteModels(list []store.Provider) error {
	provider := store.Provider{}
	for _, item := range list {
		if item.DefaultModel != "" {
			provider = item
			break
		}
	}
	if provider.BaseURL == "" {
		return nil
	}

	models := provider.Models
	if len(models) == 0 {
		models = []string{provider.DefaultModel}
	}
	entries := make([]map[string]any, 0, len(models))
	for _, id := range models {
		entry := map[string]any{"id": id}
		if looksReasoning(id) {
			entry["reasoning"] = true
		}
		entries = append(entries, entry)
	}

	config := map[string]any{
		"$schema": "https://pi.dev/schemas/models.schema.json",
		"providers": map[string]any{
			"boss": map[string]any{
				"baseUrl": provider.BaseURL,
				"api":     "openai-completions",
				"apiKey":  apiKeyOrPlaceholder(provider.APIKey),
				"models":  entries,
			},
		},
	}
	encoded, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(p.paths.ModelsJSON, append(encoded, '\n'), 0o600)
}

// Settings 是 ~/.boss/settings.json 的内容。
type Settings struct {
	AutoCheck     bool   `json:"autoCheck"`
	AutoDownload  bool   `json:"autoDownload"`
	IntervalHours int    `json:"intervalHours"`
	ChatPrompt    string `json:"chatPrompt"`
	Theme         string `json:"theme"` // auto | light | dark
}

var defaultSettings = Settings{AutoCheck: true, AutoDownload: false, IntervalHours: 6, Theme: "auto"}

func (p *ProviderStore) LoadSettings() Settings {
	raw, err := os.ReadFile(p.paths.Settings)
	if err != nil {
		return defaultSettings
	}
	settings := defaultSettings
	if err := json.Unmarshal(raw, &settings); err != nil {
		return defaultSettings
	}
	if settings.IntervalHours < 1 {
		settings.IntervalHours = 1
	}
	if settings.IntervalHours > 168 {
		settings.IntervalHours = 168
	}
	return settings
}

func (p *ProviderStore) SaveSettings(settings Settings) error {
	if settings.IntervalHours < 1 {
		settings.IntervalHours = 1
	}
	if settings.IntervalHours > 168 {
		settings.IntervalHours = 168
	}
	encoded, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(p.paths.Settings, append(encoded, '\n'), 0o600)
}

// MigrateFromDB 第一次启动时把旧数据库里的提供商/设置搬到文件里。
func (p *ProviderStore) MigrateFromDB(st *store.Store) {
	if _, err := os.Stat(p.paths.Providers); err == nil {
		return
	}
	list, err := st.ListProviders()
	if err != nil || len(list) == 0 {
		return
	}
	_ = p.save(list)
}

func newID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buf)
}

func apiKeyOrPlaceholder(key string) string {
	if strings.TrimSpace(key) == "" {
		return "local"
	}
	return key
}

func looksReasoning(id string) bool {
	lower := strings.ToLower(id)
	for _, marker := range []string{"reason", "thinking", "-r1", "qwq", "o1", "o3", "o4", "deepseek-v4", "gpt-5"} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}
