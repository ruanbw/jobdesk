// Package appcfg 把 app 的配置集中到 ~/.jobdesk 下的文件里：
// 提供商、设置、以及交给 pi 的 .pi/ 目录（models.json / mcp.json / skills / sessions）。
// SQLite 只放数据（岗位、简历、会话元信息）。
package appcfg

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/renameio/v2"
	"github.com/google/uuid"

	"jobdesk/internal/store"
)

const (
	homeDirName       = ".jobdesk"
	legacyHomeDirName = ".boss"
)

// Paths 是 ~/.jobdesk 下的全部位置。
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

// Resolve 返回 ~/.jobdesk 的布局，并把目录建好。
func Resolve() (Paths, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Paths{}, err
	}
	root := filepath.Join(home, homeDirName)
	// 品牌改名（boss → JobDesk）：旧目录整体搬过来，providers/settings/会话都不丢
	if _, statErr := os.Stat(root); os.IsNotExist(statErr) {
		legacy := filepath.Join(home, legacyHomeDirName)
		if _, legacyErr := os.Stat(legacy); legacyErr == nil {
			_ = os.Rename(legacy, root)
		}
	}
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
		if err := store.SaveSettings(defaultSettings()); err != nil {
			return Paths{}, err
		}
	} else {
		// 统一写回一次：补齐新字段（theme、filterRules 等），文件始终是完整的
		if err := store.SaveSettings(store.LoadSettings()); err != nil {
			return Paths{}, err
		}
	}
	return paths, nil
}

// ProviderStore 是提供商的唯一入口：读写 providers.json，同时生成 models.json。
type ProviderStore struct {
	paths Paths
	mu    sync.Mutex
}

func NewProviderStore(paths Paths) *ProviderStore { return &ProviderStore{paths: paths} }

func (p *ProviderStore) Paths() Paths { return p.paths }

func (p *ProviderStore) ListProviders() ([]store.Provider, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.listProvidersLocked()
}

func (p *ProviderStore) listProvidersLocked() ([]store.Provider, error) {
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
	if list == nil {
		return []store.Provider{}, nil
	}
	return list, nil
}

func (p *ProviderStore) saveLocked(list []store.Provider) error {
	encoded, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(p.paths.Providers, append(encoded, '\n'), 0o600); err != nil {
		return err
	}
	return p.writeModelsLocked(list)
}

func (p *ProviderStore) UpsertProvider(provider store.Provider) (store.Provider, error) {
	provider.BaseURL = strings.TrimSpace(provider.BaseURL)
	if provider.BaseURL == "" {
		return provider, errors.New("baseUrl 不能为空")
	}
	provider.Name = strings.TrimSpace(provider.Name)
	provider.APIKey = strings.TrimSpace(provider.APIKey)
	provider.DefaultModel = strings.TrimSpace(provider.DefaultModel)
	if provider.Kind == "" {
		provider.Kind = "openai"
	}
	if provider.Models == nil {
		provider.Models = []string{}
	}
	provider.UpdatedAt = time.Now().UnixMilli()

	p.mu.Lock()
	defer p.mu.Unlock()

	list, err := p.listProvidersLocked()
	if err != nil {
		return provider, err
	}
	if provider.ID == "" {
		provider.ID = uuid.NewString()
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
	return provider, p.saveLocked(list)
}

func (p *ProviderStore) DeleteProvider(id string) error {
	p.mu.Lock()
	defer p.mu.Unlock()

	list, err := p.listProvidersLocked()
	if err != nil {
		return err
	}
	kept := make([]store.Provider, 0, len(list))
	for _, provider := range list {
		if provider.ID != id {
			kept = append(kept, provider)
		}
	}
	return p.saveLocked(kept)
}

func effectiveDefaultModel(provider store.Provider) string {
	if m := strings.TrimSpace(provider.DefaultModel); m != "" {
		return m
	}
	for _, id := range provider.Models {
		if m := strings.TrimSpace(id); m != "" {
			return m
		}
	}
	return ""
}

// DefaultModel 返回最近保存、且有可用模型的提供商配置（缺省回退到 Models 第一项）。
func (p *ProviderStore) DefaultModel() (store.Provider, bool) {
	list, err := p.ListProviders()
	if err != nil {
		return store.Provider{}, false
	}
	for _, provider := range list {
		if model := effectiveDefaultModel(provider); model != "" {
			provider.DefaultModel = model
			return provider, true
		}
	}
	return store.Provider{}, false
}

// WriteModels 生成 pi 的 ~/.jobdesk/.pi/models.json。
func (p *ProviderStore) WriteModels(list []store.Provider) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.writeModelsLocked(list)
}

func (p *ProviderStore) writeModelsLocked(list []store.Provider) error {
	if p.paths.ModelsJSON == "" {
		return nil
	}
	provider := store.Provider{}
	for _, item := range list {
		if model := effectiveDefaultModel(item); model != "" && strings.TrimSpace(item.BaseURL) != "" {
			item.DefaultModel = model
			provider = item
			break
		}
	}
	if provider.BaseURL == "" {
		// 没有可用默认模型时清掉旧的 models.json，避免残留过期密钥与模型列表
		if err := os.Remove(p.paths.ModelsJSON); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}

	models := make([]string, 0, len(provider.Models)+1)
	seen := make(map[string]bool, len(provider.Models)+1)
	for _, id := range provider.Models {
		id = strings.TrimSpace(id)
		if id != "" && !seen[id] {
			seen[id] = true
			models = append(models, id)
		}
	}
	if !seen[provider.DefaultModel] {
		models = append([]string{provider.DefaultModel}, models...)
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
			"jobdesk": map[string]any{
				"baseUrl": provider.BaseURL,
				"api":     piAPIForKind(provider.Kind),
				"apiKey":  apiKeyOrPlaceholder(provider.APIKey),
				"models":  entries,
			},
		},
	}
	encoded, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(p.paths.ModelsJSON, append(encoded, '\n'), 0o600)
}

func piAPIForKind(kind string) string {
	switch kind {
	case "anthropic":
		return "anthropic-messages"
	case "gemini":
		return "google-generative-ai"
	default:
		return "openai-completions"
	}
}

// GreetPrefs 是打招呼语的默认风格与个人偏好配置。
type GreetPrefs struct {
	Tone            string `json:"tone"`            // professional | enthusiastic | concise | story
	MaxChars        int    `json:"maxChars"`        // 60 ~ 240，默认 120
	ExtraNote       string `json:"extraNote"`       // 个人固定补充信息，默认空
	CustomPrompt    string `json:"customPrompt"`    // 用户可选自定义补充要求，默认空
	DefaultVariants int    `json:"defaultVariants"` // 1 ~ 3，默认 1
}

// DefaultGreetPrefs 返回默认的打招呼语偏好。
func DefaultGreetPrefs() GreetPrefs {
	return GreetPrefs{
		Tone:            "professional",
		MaxChars:        120,
		ExtraNote:       "",
		CustomPrompt:    "",
		DefaultVariants: 1,
	}
}

// NormalizeGreetPrefs 对打招呼语偏好做默认值补齐与边界归一化。
func NormalizeGreetPrefs(prefs GreetPrefs) GreetPrefs {
	switch strings.ToLower(strings.TrimSpace(prefs.Tone)) {
	case "professional", "enthusiastic", "concise", "story":
		prefs.Tone = strings.ToLower(strings.TrimSpace(prefs.Tone))
	default:
		prefs.Tone = "professional"
	}

	if prefs.MaxChars <= 0 {
		prefs.MaxChars = 120
	} else if prefs.MaxChars < 60 {
		prefs.MaxChars = 60
	} else if prefs.MaxChars > 240 {
		prefs.MaxChars = 240
	}

	prefs.ExtraNote = strings.TrimSpace(prefs.ExtraNote)
	prefs.CustomPrompt = strings.TrimSpace(prefs.CustomPrompt)

	if prefs.DefaultVariants < 1 {
		prefs.DefaultVariants = 1
	} else if prefs.DefaultVariants > 3 {
		prefs.DefaultVariants = 3
	}

	return prefs
}

// FilterRules 是 BOSS 搜索/推荐列表页的筛选与排雷规则配置。
type FilterRules struct {
	Enabled          bool     `json:"enabled"`
	ExcludeCompanies []string `json:"excludeCompanies"`
	ExcludeKeywords  []string `json:"excludeKeywords"`
	MinSalaryK       int      `json:"minSalaryK"`
	HideInactiveHR   bool     `json:"hideInactiveHR"`
	DimViewed        bool     `json:"dimViewed"`
	AutoHideFlagged  bool     `json:"autoHideFlagged"`
}

// Settings 是 ~/.jobdesk/settings.json 的内容。
type Settings struct {
	AutoCheck     bool        `json:"autoCheck"`
	AutoDownload  bool        `json:"autoDownload"`
	IntervalHours int         `json:"intervalHours"`
	ChatPrompt    string      `json:"chatPrompt"`
	Theme         string      `json:"theme"` // auto | light | dark
	GreetPrefs    GreetPrefs  `json:"greetPrefs"`
	FilterRules   FilterRules `json:"filterRules"`
}

// DefaultFilterRules 返回首次初始化时的默认排雷规则（每次返回独立切片）。
func DefaultFilterRules() FilterRules {
	return FilterRules{
		Enabled:          true,
		ExcludeCompanies: []string{},
		ExcludeKeywords:  []string{"外包", "驻场", "劳务派遣"},
		MinSalaryK:       0,
		HideInactiveHR:   true,
		DimViewed:        true,
		AutoHideFlagged:  false,
	}
}

func defaultSettings() Settings {
	return Settings{
		AutoCheck:     true,
		AutoDownload:  false,
		IntervalHours: 6,
		Theme:         "auto",
		GreetPrefs:    DefaultGreetPrefs(),
		FilterRules:   DefaultFilterRules(),
	}
}

func normalizeStringList(items []string) []string {
	if len(items) == 0 {
		return []string{}
	}
	out := make([]string, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for _, raw := range items {
		item := strings.TrimSpace(raw)
		if item == "" {
			continue
		}
		if _, exists := seen[item]; exists {
			continue
		}
		seen[item] = struct{}{}
		out = append(out, item)
	}
	return out
}

func normalizeFilterRules(rules FilterRules) FilterRules {
	rules.ExcludeCompanies = normalizeStringList(rules.ExcludeCompanies)
	rules.ExcludeKeywords = normalizeStringList(rules.ExcludeKeywords)
	if rules.MinSalaryK < 0 {
		rules.MinSalaryK = 0
	}
	return rules
}

func normalizeSettings(settings Settings) Settings {
	if settings.IntervalHours < 1 {
		settings.IntervalHours = 1
	}
	if settings.IntervalHours > 168 {
		settings.IntervalHours = 168
	}
	switch settings.Theme {
	case "auto", "light", "dark":
	default:
		settings.Theme = "auto"
	}
	settings.GreetPrefs = NormalizeGreetPrefs(settings.GreetPrefs)
	settings.FilterRules = normalizeFilterRules(settings.FilterRules)
	return settings
}

func (p *ProviderStore) LoadSettings() Settings {
	p.mu.Lock()
	defer p.mu.Unlock()

	raw, err := os.ReadFile(p.paths.Settings)
	if err != nil {
		return defaultSettings()
	}
	settings := defaultSettings()
	if err := json.Unmarshal(raw, &settings); err != nil {
		return defaultSettings()
	}
	return normalizeSettings(settings)
}

func (p *ProviderStore) SaveSettings(settings Settings) error {
	settings = normalizeSettings(settings)
	encoded, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return writeFileAtomic(p.paths.Settings, append(encoded, '\n'), 0o600)
}

// MigrateFromDB 第一次启动时把旧数据库里的提供商/设置搬到文件里。
func (p *ProviderStore) MigrateFromDB(st *store.Store) {
	p.mu.Lock()
	defer p.mu.Unlock()

	if _, err := os.Stat(p.paths.Providers); err == nil {
		return
	}
	list, err := st.ListProviders()
	if err != nil || len(list) == 0 {
		return
	}
	_ = p.saveLocked(list)
}

// writeFileAtomic 使用 google/renameio 原子写文件，避免并发读写或崩溃留下半截 JSON。
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return renameio.WriteFile(path, data, perm)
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
