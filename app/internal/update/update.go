package update

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/endpoint"

	"bossapp/internal/store"
)

// Info 是给界面看的检查结果。
type Info struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	Notes     string `json:"notes"`
	Available bool   `json:"available"`
}

// Service 包一层 Wails updater：只做「检查 / 安装」，窗口交给前端。
type Service struct {
	up      *updater.Updater
	current string
	emit    func(string, any)

	mu   sync.Mutex
	last *updater.Release
}

// host 实现 updater.Host：事件转给前端，窗口不开（用我们自己的 UI）。
type host struct {
	emit func(string, any)
	quit func()
}

func (h host) Emit(name string, data ...any) bool {
	if h.emit != nil {
		var payload any
		switch len(data) {
		case 0:
		case 1:
			payload = data[0]
		default:
			payload = data
		}
		h.emit(name, payload)
	}
	return true
}

func (h host) OnEvent(string, func(any)) func() { return func() {} }

func (h host) OpenWindow(updater.WindowOptions) updater.WindowHandle { return nil }

func (h host) Quit() {
	if h.quit != nil {
		h.quit()
	}
}

// New 组装 updater。publicKeyBase64 为空时只做 sha256 校验（不验签）。
func New(currentVersion, manifestURL, publicKeyBase64 string, emit func(string, any), quit func()) (*Service, error) {
	if manifestURL == "" {
		return nil, errors.New("没有配置更新清单地址")
	}

	service := &Service{current: currentVersion, emit: emit}
	service.up = updater.New(host{emit: emit, quit: quit})

	provider, err := endpoint.New(endpoint.Config{URL: manifestURL})
	if err != nil {
		return nil, err
	}

	config := updater.Config{
		CurrentVersion: strings.TrimPrefix(currentVersion, "v"),
		Providers:      []updater.Provider{provider},
	}
	if publicKeyBase64 != "" {
		raw, err := base64.StdEncoding.DecodeString(publicKeyBase64)
		if err != nil {
			return nil, err
		}
		config.PublicKey = raw
	}
	if err := service.up.Init(config); err != nil {
		return nil, err
	}
	return service, nil
}

func (s *Service) CurrentVersion() string { return s.current }

// Check 返回是否有新版本；没有更新时 Available=false。
func (s *Service) Check(ctx context.Context) (Info, error) {
	info := Info{Current: s.current}

	release, err := s.up.Check(ctx)
	if err != nil {
		return info, err
	}
	if release == nil {
		return info, nil
	}

	s.mu.Lock()
	s.last = release
	s.mu.Unlock()

	info.Latest = release.Version
	info.Notes = release.Notes
	info.Available = true
	return info, nil
}

// Install 下载、校验、替换并重启（updater 负责 helper 进程）。
func (s *Service) Install(ctx context.Context) error {
	s.mu.Lock()
	hasRelease := s.last != nil
	s.mu.Unlock()

	if !hasRelease {
		if _, err := s.Check(ctx); err != nil {
			return err
		}
	}
	return s.up.DownloadAndInstall(ctx)
}

// Restart 用 updater 的 helper 进程替换并重启应用。
func (s *Service) Restart(ctx context.Context) error { return s.up.Restart(ctx) }

// State 透出 updater 状态，界面可显示"下载中/校验中/安装中"。
func (s *Service) State() string { return string(s.up.State()) }

// ---- 发布清单：sha256 + ed25519 签名 ----
// Artifact 描述发布清单里的一条产物。
type Artifact struct {
	Platform string
	Arch     string // 用 Go 的 GOARCH 命名：amd64 / arm64
	File     string // 本地文件路径
	URL      string // 下载地址（可为空，默认用文件名）
}

type manifestArtifact struct {
	URL           string `json:"url"`
	Filename      string `json:"filename"`
	Filetype      string `json:"filetype,omitempty"`
	Size          int64  `json:"size"`
	Platform      string `json:"platform"`
	Arch          string `json:"arch"`
	DigestAlgo    string `json:"digestAlgo"`
	Digest        string `json:"digest"`
	SignatureAlgo string `json:"signatureAlgo"`
	Signature     string `json:"signature"`
}

type manifest struct {
	SchemaVersion int                `json:"schemaVersion"`
	Version       string             `json:"version"`
	Notes         string             `json:"notes,omitempty"`
	PublishedAt   string             `json:"publishedAt"`
	Artifacts     []manifestArtifact `json:"artifacts"`
}

// BuildManifest 计算每个产物的 sha256，用 ed25519 对「摘要本身」签名，产出更新清单。
// 与 Wails updater 的 ed25519 校验约定一致（签名对象是 digest，不是整文件）。
func BuildManifest(version, notes, baseURL string, artifacts []Artifact, key ed25519.PrivateKey) ([]byte, error) {
	if len(artifacts) == 0 {
		return nil, fmt.Errorf("没有产物")
	}

	out := manifest{
		SchemaVersion: 1,
		Version:       version,
		Notes:         notes,
		PublishedAt:   time.Now().UTC().Format(time.RFC3339),
	}

	for _, artifact := range artifacts {
		data, err := os.ReadFile(artifact.File)
		if err != nil {
			return nil, err
		}
		digest := sha256.Sum256(data)

		url := artifact.URL
		if url == "" {
			url = filepath.Base(artifact.File)
		}
		if baseURL != "" {
			url = baseURL + "/" + url
		}

		out.Artifacts = append(out.Artifacts, manifestArtifact{
			URL:           url,
			Filename:      filepath.Base(artifact.File),
			Filetype:      filetypeOf(artifact.File),
			Size:          int64(len(data)),
			Platform:      artifact.Platform,
			Arch:          artifact.Arch,
			DigestAlgo:    "sha256",
			Digest:        base64.StdEncoding.EncodeToString(digest[:]),
			SignatureAlgo: "ed25519",
			Signature:     base64.StdEncoding.EncodeToString(ed25519.Sign(key, digest[:])),
		})
	}

	return json.MarshalIndent(out, "", "  ")
}

func filetypeOf(name string) string {
	switch filepath.Ext(name) {
	case ".zip":
		return "zip"
	case ".tar":
		return "tar"
	case ".gz":
		return "gz"
	}
	return ""
}

// ---- 正式版的更新策略设置 ----

// Settings 是用户在界面上可调的更新策略。
type Settings struct {
	AutoCheck     bool `json:"autoCheck"`     // 自动检测新版本
	AutoDownload  bool `json:"autoDownload"`  // 检测到就自动下载并安装
	IntervalHours int  `json:"intervalHours"` // 检测频率（小时）
}

const settingsKey = "update.settings"

var defaultSettings = Settings{AutoCheck: true, AutoDownload: false, IntervalHours: 6}

// LoadSettings 从 app 数据库读策略，缺失或损坏时回落默认值。
func LoadSettings(st *store.Store) Settings {
	raw := st.Setting(settingsKey, "")
	if raw == "" {
		return defaultSettings
	}

	settings := defaultSettings
	if err := json.Unmarshal([]byte(raw), &settings); err != nil {
		return defaultSettings
	}
	return settings.normalized()
}

func SaveSettings(st *store.Store, settings Settings) error {
	settings = settings.normalized()
	encoded, err := json.Marshal(settings)
	if err != nil {
		return err
	}
	return st.SetSetting(settingsKey, string(encoded))
}

// normalized 把频率限制在 1 小时 ~ 7 天，避免填出疯狂轮询。
func (s Settings) normalized() Settings {
	if s.IntervalHours < 1 {
		s.IntervalHours = 1
	}
	if s.IntervalHours > 168 {
		s.IntervalHours = 168
	}
	return s
}

func (s Settings) Interval() time.Duration {
	return time.Duration(s.normalized().IntervalHours) * time.Hour
}
