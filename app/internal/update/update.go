package update

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/endpoint"
)

type Info struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	Notes     string `json:"notes"`
	Available bool   `json:"available"`
}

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

func (s *Service) Restart(ctx context.Context) error { return s.up.Restart(ctx) }

func (s *Service) State() string { return string(s.up.State()) }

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
	// Mirrors 是下载镜像前缀（如 https://ghfast.top/），拼在 url 前面；
	// 镜像只负责搬运字节，可信性仍来自 digest/signature，所以镜像列表
	// 可以随手加。Wails 的 endpoint provider 会忽略这个字段。
	Mirrors []string `json:"mirrors,omitempty"`
}

type manifest struct {
	SchemaVersion int                `json:"schemaVersion"`
	Version       string             `json:"version"`
	Notes         string             `json:"notes,omitempty"`
	PublishedAt   string             `json:"publishedAt"`
	// RuntimeVersion 标识这次发布附带的内置运行时（bun + pi）。
	// 客户端用它判断自己 app data 里的运行时副本要不要换：
	// 薄包（thin）不含 runtime，所以只有 "本次需要升运行时" 时才该去下 full 包。
	// 目前客户端不消费这个字段（M2），但先落到清单里，避免两端口径不一致。
	RuntimeVersion string             `json:"runtimeVersion,omitempty"`
	Artifacts      []manifestArtifact `json:"artifacts"`
}

// ManifestOptions 是 BuildManifest 的元信息。
type ManifestOptions struct {
	Version        string
	Notes          string
	BaseURL        string   // 产物下载地址前缀（GitHub Release 地址）
	RuntimeVersion string   // 可选，见 manifest.RuntimeVersion
	Mirrors        []string // 可选，下载镜像前缀，写进每个产物
}

// 与 Wails updater 的 ed25519 校验约定一致（签名对象是 digest，不是整文件）。
func BuildManifest(opts ManifestOptions, artifacts []Artifact, key ed25519.PrivateKey) ([]byte, error) {
	if len(artifacts) == 0 {
		return nil, fmt.Errorf("没有产物")
	}

	out := manifest{
		SchemaVersion:  1,
		Version:        opts.Version,
		Notes:          opts.Notes,
		PublishedAt:    time.Now().UTC().Format(time.RFC3339),
		RuntimeVersion: opts.RuntimeVersion,
	}

	for _, artifact := range artifacts {
		size, digest, err := hashFile(artifact.File)
		if err != nil {
			return nil, err
		}

		url := artifact.URL
		if url == "" {
			url = filepath.Base(artifact.File)
		}
		if opts.BaseURL != "" {
			url = strings.TrimRight(opts.BaseURL, "/") + "/" + strings.TrimLeft(url, "/")
		}

		out.Artifacts = append(out.Artifacts, manifestArtifact{
			URL:           url,
			Filename:      filepath.Base(artifact.File),
			Filetype:      filetypeOf(artifact.File),
			Size:          size,
			Platform:      artifact.Platform,
			Arch:          artifact.Arch,
			DigestAlgo:    "sha256",
			Digest:        base64.StdEncoding.EncodeToString(digest[:]),
			SignatureAlgo: "ed25519",
			Signature:     base64.StdEncoding.EncodeToString(ed25519.Sign(key, digest[:])),
			Mirrors:       opts.Mirrors,
		})
	}

	return json.MarshalIndent(out, "", "  ")
}

func hashFile(path string) (int64, [sha256.Size]byte, error) {
	var zero [sha256.Size]byte
	file, err := os.Open(path)
	if err != nil {
		return 0, zero, err
	}
	defer file.Close()

	hasher := sha256.New()
	size, err := io.Copy(hasher, file)
	if err != nil {
		return 0, zero, err
	}
	var sum [sha256.Size]byte
	copy(sum[:], hasher.Sum(nil))
	return size, sum, nil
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
