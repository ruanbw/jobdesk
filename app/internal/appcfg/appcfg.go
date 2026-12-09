// Package appcfg 把 app 的配置集中到 ~/.jobdesk 下的文件里：
// 提供商、设置、以及交给 pi 的 .pi/ 目录（models.json / mcp.json / skills / sessions）。
// SQLite 只放数据（岗位、简历、会话元信息）。
package appcfg

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"jobdesk/internal/atomicfile"

	"jobdesk/internal/store"
)

const homeDirName = ".jobdesk"

type Paths struct {
	Root          string
	Providers     string
	Settings      string
	WindowState   string
	PiDir         string
	ModelsJSON    string
	MCPJSON       string
	SkillsDir     string
	SessionsDir   string
	Conversations string
}

func Resolve() (Paths, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Paths{}, err
	}
	root := filepath.Join(home, homeDirName)
	piDir := filepath.Join(root, ".pi")

	paths := Paths{
		Root:          root,
		Providers:     filepath.Join(root, "providers.json"),
		Settings:      filepath.Join(root, "settings.json"),
		WindowState:   filepath.Join(root, "window.json"),
		PiDir:         piDir,
		ModelsJSON:    filepath.Join(piDir, "models.json"),
		MCPJSON:       filepath.Join(piDir, "mcp.json"),
		SkillsDir:     filepath.Join(piDir, "skills"),
		SessionsDir:   filepath.Join(piDir, "sessions"),
		Conversations: filepath.Join(root, "conversations"),
	}

	for _, dir := range []string{root, piDir, paths.SkillsDir, paths.SessionsDir, paths.Conversations} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return Paths{}, err
		}
		// 已存在的旧目录(rwxr-xr-x)也要收紧：里面有明文 API key 与简历快照；收紧失败向上抛，别带着宽权限继续跑
		if err := os.Chmod(dir, 0o700); err != nil {
			return Paths{}, err
		}
	}

	// 只在文件不存在时把默认设置落盘，方便用户直接编辑。
	// 原先每次启动都 SaveSettings(LoadSettings())：用户手改 JSON 多一个逗号 →
	// Unmarshal 失败 → LoadSettings 回默认值 → 立刻被回写，
	// chatPrompt / filterRules / theme / greetPrefs 全部静默消失。
	store := NewProviderStore(paths)
	if _, err := os.Stat(paths.Settings); os.IsNotExist(err) {
		if err := store.SaveSettings(defaultSettings()); err != nil {
			return Paths{}, err
		}
	}
	return paths, nil
}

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
	// providers.json 与 models.json 非原子双写：先留旧 providers 内容，models 写失败时回滚文件，
	// 保住「文件对」；不回滚的话 providers 已换新而 models 还是旧端点/已删供应商的明文密钥残留
	prevProviders, prevErr := os.ReadFile(p.paths.Providers)
	hadPrevProviders := prevErr == nil
	if err := writeFileAtomic(p.paths.Providers, append(encoded, '\n'), 0o600); err != nil {
		return err
	}
	if err := p.writeModelsLocked(list); err != nil {
		if hadPrevProviders {
			_ = writeFileAtomic(p.paths.Providers, prevProviders, 0o600)
		} else {
			_ = os.Remove(p.paths.Providers)
		}
		return err
	}
	return nil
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

func (p *ProviderStore) WriteModels(list []store.Provider) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	// 调用方手里的列表是锁外快照，可能已被并发保存刷新：锁内以文件最新列表为准（文件不存在/不可读才用传入列表）
	if fresh, err := p.listProvidersLocked(); err == nil && len(fresh) > 0 {
		list = fresh
	}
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

type GreetPrefs struct {
	Tone            string `json:"tone"`            // professional | enthusiastic | concise | story
	MaxChars        int    `json:"maxChars"`        // 60 ~ 240，默认 120
	ExtraNote       string `json:"extraNote"`       // 个人固定补充信息，默认空
	CustomPrompt    string `json:"customPrompt"`    // 用户可选自定义补充要求，默认空
	DefaultVariants int    `json:"defaultVariants"` // 1 ~ 3，默认 1
}

func DefaultGreetPrefs() GreetPrefs {
	return GreetPrefs{
		Tone:            "professional",
		MaxChars:        120,
		ExtraNote:       "",
		CustomPrompt:    "",
		DefaultVariants: 1,
	}
}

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

type FilterRules struct {
	Enabled          bool     `json:"enabled"`
	ExcludeCompanies []string `json:"excludeCompanies"`
	ExcludeKeywords  []string `json:"excludeKeywords"`
	MinSalaryK       int      `json:"minSalaryK"`
	HideInactiveHR   bool     `json:"hideInactiveHR"`
	DimViewed        bool     `json:"dimViewed"`
	AutoHideFlagged  bool     `json:"autoHideFlagged"`
}

type Settings struct {
	AutoCheck     bool        `json:"autoCheck"`
	AutoDownload  bool        `json:"autoDownload"`
	IntervalHours int         `json:"intervalHours"`
	ChatPrompt    string      `json:"chatPrompt"`
	Theme         string      `json:"theme"` // auto | light | dark
	GreetPrefs    GreetPrefs  `json:"greetPrefs"`
	FilterRules   FilterRules `json:"filterRules"`
}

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

// NormalizeFilterRules 对外出口：与扩展端 normalizeFilterRules 语义对齐（双向夹紧最低薪资）。
func NormalizeFilterRules(rules FilterRules) FilterRules {
	return normalizeFilterRules(rules)
}

func normalizeFilterRules(rules FilterRules) FilterRules {
	rules.ExcludeCompanies = normalizeStringList(rules.ExcludeCompanies)
	rules.ExcludeKeywords = normalizeStringList(rules.ExcludeKeywords)
	if rules.MinSalaryK < 0 {
		rules.MinSalaryK = 0
	}
	if rules.MinSalaryK > 999 {
		rules.MinSalaryK = 999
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
	settings, err := p.loadSettingsLocked()
	if err != nil {
		log.Printf("读取 settings.json 失败（读路径返回兜底默认设置）: %v", err)
	}
	return settings
}

// loadSettingsLocked 调用方必须已持有 p.mu。文件不存在回默认（无错）；
// 其他读取错误与解析失败返回错误——UpdateSettings 据此中止保存，不以默认设置覆盖用户原文件
// （此前读失败等同不存在，后续 POST /api/settings 直接拿默认覆盖，chatPrompt 等字段全丢）。
// 解析失败仍返回默认设置供只读场景兜底，同时留一份 .bak 供手工恢复。
func (p *ProviderStore) loadSettingsLocked() (Settings, error) {
	raw, err := os.ReadFile(p.paths.Settings)
	if err != nil {
		if os.IsNotExist(err) {
			return defaultSettings(), nil
		}
		return defaultSettings(), err
	}
	settings := defaultSettings()
	if err := json.Unmarshal(raw, &settings); err != nil {
		backup := p.paths.Settings + ".bak"
		if backupErr := atomicfile.WriteFile(backup, raw, 0o600); backupErr != nil {
			log.Printf("settings.json 解析失败且备份失败: %v（解析错误: %v）", backupErr, err)
		} else {
			log.Printf("settings.json 解析失败，已备份到 %s（解析错误: %v）", backup, err)
		}
		return defaultSettings(), err
	}
	return normalizeSettings(settings), nil
}

func (p *ProviderStore) SaveSettings(settings Settings) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.saveSettingsLocked(settings)
}

// saveSettingsLocked 调用方必须已持有 p.mu。
func (p *ProviderStore) saveSettingsLocked(settings Settings) error {
	settings = normalizeSettings(settings)
	encoded, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(p.paths.Settings, append(encoded, '\n'), 0o600)
}

// UpdateSettings 在一把锁内完成读-改-写并返回落盘后的快照，
// 避免「LoadSettings → 改字段 → SaveSettings」分段加锁时的 lost-update 竞态。
func (p *ProviderStore) UpdateSettings(mutator func(*Settings)) (Settings, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	settings, err := p.loadSettingsLocked()
	if err != nil {
		// 读失败/解析失败时中止：不以默认设置继续保存覆盖原文件
		return Settings{}, err
	}
	mutator(&settings)
	if err := p.saveSettingsLocked(settings); err != nil {
		return Settings{}, err
	}
	saved, _ := p.loadSettingsLocked()
	return saved, nil
}

func (p *ProviderStore) MigrateFromDB(st *store.Store) {
	p.mu.Lock()
	defer p.mu.Unlock()

	// providers.json 已存在不等于迁移完成：上次可能在写文件后、清 DB/写 models 前崩溃。
	// DB 里还有旧记录就以文件为准补完（重写 models + 清 DB），幂等可重试。
	if _, err := os.Stat(p.paths.Providers); err == nil {
		if dbList, dbErr := st.ListProviders(); dbErr == nil && len(dbList) > 0 {
			if fileList, fileErr := p.listProvidersLocked(); fileErr == nil {
				if writeErr := p.writeModelsLocked(fileList); writeErr != nil {
					log.Printf("迁移补完：重写 models.json 失败，保留 DB 记录以便重试: %v", writeErr)
					return
				}
				if clearErr := st.ClearLegacyProviders(); clearErr != nil {
					log.Printf("迁移补完：清理 DB 旧 providers 明文密钥失败: %v", clearErr)
				}
			}
		}
		return
	}
	list, err := st.ListProviders()
	if err != nil || len(list) == 0 {
		return
	}
	if err := p.saveLocked(list); err != nil {
		log.Printf("providers 迁移写文件失败，保留 DB 中的旧记录以便重试: %v", err)
		return
	}
	// 文件已落盘：清掉 DB 里的明文 key 残留（否则备份/旧库拷贝仍含密钥）
	if err := st.ClearLegacyProviders(); err != nil {
		log.Printf("清理 DB 中旧 providers 明文密钥失败: %v", err)
	}
}

// writeFileAtomic 原子写文件（同目录临时文件 + fsync + rename），
// 避免并发读写或崩溃留下半截 JSON。用 internal/atomicfile 而非 google/renameio：
// 后者带 `//go:build !windows`，Windows 目标编译不过。
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return atomicfile.WriteFile(path, data, perm)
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
