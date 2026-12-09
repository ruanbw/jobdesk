package update

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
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

	"encoding/hex"
	"net/url"
	"regexp"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/endpoint"
	"golang.org/x/mod/semver"
	"net/http"
	"runtime"
)

type Info struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	Notes     string `json:"notes"`
	Available bool   `json:"available"`
	// Blocked 非空：这个版本在这台机器上装不上（校验失败、目录不可写、被系统
	// 策略拒绝），内容是原因。自动流程会跳过它，直到用户手动重试。
	Blocked string `json:"blocked,omitempty"`
}

type Service struct {
	up      *updater.Updater
	current string
	emit    func(string, any)

	manifestURL string
	publicKey   ed25519.PublicKey
	// verifiedVersion 是最近一次整份清单验签通过的版本号，Install 据此决定是否还要重验
	verifiedVersion string

	// installMu 串行完整安装流程（prepare 在调用方、service 内只锁 DownloadAndInstall 段，
	// 调用方层面的 prepareUpdate 竞态由 main 的安装入口顺序保证；这里防双击并发 Install 互踩状态）
	installMu sync.Mutex

	mu   sync.Mutex
	last *updater.Release
	// lastErr 是 updater 最近一次失败（stage + message）。卸载/替换阶段的失败
	// 是这台机器装不上，下载阶段的只是网络问题——两者不能一样处理。
	lastErr *errorNote
}

type errorNote struct {
	stage   string
	message string
}

// host 实现 updater.Host：事件转给前端，窗口不开（用我们自己的 UI）。
type host struct {
	emit    func(string, any)
	quit    func()
	onError func(stage, message string)
}

func (h host) Emit(name string, data ...any) bool {
	var payload any
	switch len(data) {
	case 0:
	case 1:
		payload = data[0]
	default:
		payload = data
	}
	// 失败阶段要先记下：updater 的 Install 只返回一个 error，不告诉我们是哪一段坏了。
	if h.onError != nil && name == updater.EventError {
		if info, ok := payload.(updater.ErrorInfo); ok {
			h.onError(string(info.Stage), info.Message)
		}
	}
	if h.emit != nil {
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

	service := &Service{current: currentVersion, emit: emit, manifestURL: manifestURL}
	service.up = updater.New(host{
		emit: emit,
		quit: quit,
		onError: func(stage, message string) {
			service.mu.Lock()
			service.lastErr = &errorNote{stage: stage, message: message}
			service.mu.Unlock()
		},
	})

	// 不设 http.Client 总超时：更新包约 70MB，慢网络上 30s 必然下不完；
	// 总时限改由 Install 的 ctx（30 分钟）控制，与运行时下载口径一致。
	provider, err := endpoint.New(endpoint.Config{URL: manifestURL, HTTPClient: &http.Client{}})
	if err != nil {
		return nil, err
	}

	config := updater.Config{
		CurrentVersion: strings.TrimPrefix(currentVersion, "v"),
		Providers:      []updater.Provider{provider},
	}
	// 没有公钥的更新通道一律拒绝初始化：Wails 在无公钥时只验 digest 甚至不验，
	// 静默降级等于「无签名也能装」。调用方应把这个错误当「更新不可用」处理。
	rawKey, err := base64.StdEncoding.DecodeString(strings.TrimSpace(publicKeyBase64))
	if err != nil {
		return nil, fmt.Errorf("更新公钥格式不对: %w", err)
	}
	if len(rawKey) != ed25519.PublicKeySize {
		return nil, errors.New("没有配置更新公钥，拒绝初始化更新服务")
	}
	config.PublicKey = rawKey
	service.publicKey = ed25519.PublicKey(rawKey)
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

	// 整份清单验签：Wails 只验产物 digest 签名，清单元数据（版本号）不在签名内——
	// 控制清单者可把旧产物重排进大版本号重复降级。验不过直接报错，不报「有新版」。
	if err := s.verifyReleaseManifest(ctx, release.Version); err != nil {
		return info, err
	}

	s.mu.Lock()
	s.last = release
	s.mu.Unlock()

	info.Latest = release.Version
	info.Notes = release.Notes
	info.Available = true
	// 这个版本以前在本机装不上：仍然报“有新版”，但把原因带上，
	// 让界面说清“不是没检查到，是装不上”。
	if b := ReadBlocked(s.current); b != nil && b.Version == release.Version {
		info.Blocked = b.Reason
	}
	return info, nil
}

func (s *Service) Install(ctx context.Context) error {
	if !s.installMu.TryLock() {
		return errors.New("更新正在安装中，请稍候")
	}
	defer s.installMu.Unlock()
	// 总时限兜底：自定义 client 无总超时，ctx 到期即取消下载（与运行时下载的 30 分钟口径一致）
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()

	s.mu.Lock()
	hasRelease := s.last != nil
	version := ""
	if s.last != nil {
		version = s.last.Version
	}
	// 每次安装都是一次新尝试：上一次的失败原因不能带到这一次。
	s.lastErr = nil
	s.mu.Unlock()

	if !hasRelease {
		info, err := s.Check(ctx)
		if err != nil {
			return err
		}
		version = info.Latest
	}

	s.mu.Lock()
	alreadyVerified := s.verifiedVersion != "" && strings.TrimPrefix(s.verifiedVersion, "v") == strings.TrimPrefix(version, "v")
	s.mu.Unlock()
	if !alreadyVerified {
		if err := s.verifyReleaseManifest(ctx, version); err != nil {
			return err
		}
	}

	err := s.up.DownloadAndInstall(ctx)
	if err == nil {
		ClearBlocked()
		return nil
	}

	// 只有 verify/install 阶段的失败是“这台机器装不上”（签名不符、目录不可写、
	// 被系统策略拒绝）：下载/检查失败只是网络，重试有意义，不能记成阻断。
	s.mu.Lock()
	note := s.lastErr
	s.mu.Unlock()
	if note != nil && version != "" && (note.stage == string(updater.StageVerify) || note.stage == string(updater.StageInstall)) {
		NoteBlocked(version, note.message)
	}
	return err
}

func (s *Service) Restart(ctx context.Context) error { return s.up.Restart(ctx) }

func (s *Service) State() string { return string(s.up.State()) }

// AutoDownloadOpen 报告现在能不能自动下载：24 小时内最多一次（见 throttle.go）。
// 手动点更新不走这个判断。
func (s *Service) AutoDownloadOpen() bool { return FetchOpen(FetchedAt(), time.Now()) }

// NoteDownloaded 记下这次自动下载的时间。
func (s *Service) NoteDownloaded() { NoteFetched(time.Now()) }

// Blocked 是这个版本在本机的阻断记录，nil 表示没有；current 追平后自动失效。
func (s *Service) Blocked() *Blocked { return ReadBlocked(s.current) }

// Retry 清掉阻断记录，供用户手动“再试一次”。
func (s *Service) Retry() { ClearBlocked() }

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

// manifestRuntime 是这次发布附带的内置运行时（bun + pi）。
//
// 它和应用包分开下发：Windows 的更新包只能是单个 exe，macOS 的 thin 包不含 runtime，
// 所以升级运行时只能在版本变化时由应用自己拉一次（见 runtime.go）。
// Version 与包内的 runtime/VERSION 逐字比较（由 fetch-runtime.sh 写入）。
type manifestRuntime struct {
	Version   string             `json:"version"`
	Artifacts []manifestArtifact `json:"artifacts"`
}

type manifest struct {
	SchemaVersion int    `json:"schemaVersion"`
	Version       string `json:"version"`
	Notes         string `json:"notes,omitempty"`
	PublishedAt   string `json:"publishedAt"`

	Artifacts []manifestArtifact `json:"artifacts"`
	Runtime   *manifestRuntime   `json:"runtime,omitempty"`

	// Signature 是整份清单（去掉本字段后的规范化 JSON）的 ed25519 签名。
	// 产物级签名只覆盖 digest：控制清单者能把旧的合法签名产物重排进新版本号冒充新版安装（重复降级）。
	// 清单级签名覆盖 version/publishedAt 与每产物的 platform/arch/url/size/digest，改任何一项都验不过。
	Signature string `json:"signature,omitempty"`
}

// ManifestOptions 是 BuildManifest 的元信息。
type ManifestOptions struct {
	Version string
	Notes   string
	BaseURL string // 产物下载地址前缀（GitHub Release 地址）

	// 运行时那一条：两样都给才会写进清单。
	RuntimeVersion   string
	RuntimeArtifacts []Artifact
}

// 与 Wails updater 的 ed25519 校验约定一致（签名对象是 digest，不是整文件）。
func BuildManifest(opts ManifestOptions, artifacts []Artifact, key ed25519.PrivateKey) ([]byte, error) {
	if len(artifacts) == 0 {
		return nil, fmt.Errorf("没有产物")
	}
	if v := strings.TrimSpace(opts.Version); v == "" || !semver.IsValid("v"+strings.TrimPrefix(v, "v")) {
		return nil, fmt.Errorf("版本号 %q 不是合法 semver", opts.Version)
	}

	built, err := buildArtifacts(opts, artifacts, key)
	if err != nil {
		return nil, err
	}
	out := manifest{
		SchemaVersion: 1,
		Version:       opts.Version,
		Notes:         opts.Notes,
		PublishedAt:   time.Now().UTC().Format(time.RFC3339),
		Artifacts:     built,
	}

	if opts.RuntimeVersion != "" && len(opts.RuntimeArtifacts) > 0 {
		runtimes, err := buildArtifacts(opts, opts.RuntimeArtifacts, key)
		if err != nil {
			return nil, err
		}
		out.Runtime = &manifestRuntime{Version: opts.RuntimeVersion, Artifacts: runtimes}
	}

	canonical, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return nil, err
	}
	out.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(key, canonical))
	return json.MarshalIndent(out, "", "  ")
}

/** verifyManifestSignature 校验整份清单签名：解码后去掉 signature 字段重新规范化序列化，与签名比对。
 *  struct 字段序固定，构建端与校验端用同一序列化，逐字节可复现。 */
func verifyManifestSignature(raw []byte, publicKey ed25519.PublicKey) (*manifest, error) {
	if len(publicKey) != ed25519.PublicKeySize {
		return nil, errors.New("没有配置更新公钥，拒绝信任更新清单")
	}
	var doc manifest
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&doc); err != nil {
		return nil, fmt.Errorf("更新清单解析失败: %w", err)
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return nil, errors.New("更新清单包含尾随数据")
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(doc.Signature))
	if err != nil || len(sig) != ed25519.SignatureSize {
		return nil, errors.New("更新清单缺少有效的整份签名")
	}
	doc.Signature = ""
	canonical, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return nil, err
	}
	if !ed25519.Verify(publicKey, canonical, sig) {
		return nil, errors.New("更新清单签名校验失败")
	}
	return &doc, nil
}

// buildArtifacts 把一个 Artifact 列表算成带 sha256 + ed25519 签名的清单条目。
func buildArtifacts(opts ManifestOptions, artifacts []Artifact, key ed25519.PrivateKey) ([]manifestArtifact, error) {
	out := make([]manifestArtifact, 0, len(artifacts))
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

		out = append(out, manifestArtifact{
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
		})
	}
	return out, nil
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

// ── 以下为内置运行时（bun + pi）的自我更新，原 internal/update/runtime.go ──

// runtimeVersionFile 记着运行时来自哪个构建（bun<ver>+pi<ver>，由 fetch-runtime.sh 写入）。
const runtimeVersionFile = "VERSION"

// RuntimeVersionIn 读运行时目录里的版本标识，"" 表示没有（源码拷贝、旧版本、
// 或者目录还不存在）。空值会让 EnsureRuntime 认为需要更新一次。
func RuntimeVersionIn(dir string) string {
	raw, err := os.ReadFile(filepath.Join(dir, runtimeVersionFile))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

// EnsureRuntime 在 dir 里的运行时与清单声明的不一致时更新它，返回更新后的版本。
// 清单没有 runtime 段、目录里没有已装的运行时、或版本已一致时，原样返回。
//
// 调用点只在启动阶段的后台 goroutine 里：它可能下载 ~90MB。
func EnsureRuntime(ctx context.Context, manifestURL string, publicKey ed25519.PublicKey, dir string) (string, error) {
	if manifestURL == "" || len(publicKey) != ed25519.PublicKeySize {
		// 没有公钥的构建本来就不该装任何东西（与 UpdateAPI.Install 的口径一致）
		return "", nil
	}
	reconcileRuntimeDir(dir)
	// 没有已装运行时（thin 包无内置 runtime、或 appdata 里被删/损坏）时同样允许从清单自举下载：
	// 此前直接返回假设由 ensureRuntime 复制，但 thin 包根本没有可复制的那份，运行时永久不可用。
	// 有内置副本的包在 EnsureRuntime 之前已被 ensureRuntime 复制好，走下面的版本比对路径。
	doc, err := fetchManifest(ctx, manifestURL, publicKey)
	if err != nil {
		return "", err
	}
	if doc.Runtime == nil || doc.Runtime.Version == "" {
		return "", nil
	}
	want := doc.Runtime.Version
	installed := RuntimeVersionIn(dir)
	if installed == want {
		return want, nil
	}
	// 防旧清单重放降级：签名对象只有 digest，往期合法清单永远验签通过。
	// 本机记下见过的最高运行时版本，低于它的一律拒绝。
	floor := runtimeVersionFloor(dir)
	if floor == "" {
		floor = installed
	}
	if compareRuntimeVersions(want, floor) < 0 {
		return "", fmt.Errorf("拒绝回滚运行时：清单版本 %s 低于本机已见最高版本 %s", want, floor)
	}

	artifact, ok := pickArtifact(doc.Runtime.Artifacts, runtime.GOOS, runtime.GOARCH)
	if !ok {
		// 这个平台这次没发运行时包：不算错误，保持现状
		return "", nil
	}
	if err := installRuntime(ctx, artifact, want, dir, publicKey); err != nil {
		return "", err
	}
	rememberRuntimeVersion(dir, want)
	return want, nil
}

// runtimeVersionFloorFile 记本机见过的最高运行时版本（放在运行时目录的父级，
// 整目录替换时不会被新 staging 抹掉）。
const runtimeVersionFloorFile = ".jobdesk-runtime-max-version"

func runtimeVersionFloor(dir string) string {
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(dir), runtimeVersionFloorFile))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

func rememberRuntimeVersion(dir, version string) {
	// 无数字的「版本」没有序意义，不写入地板（防被清单改写成 bun999… 之类毒化地板后永久拒绝合法更新）
	if len(runtimeVersionNumbers(version)) == 0 {
		return
	}
	if compareRuntimeVersions(version, runtimeVersionFloor(dir)) < 0 {
		return
	}
	path := filepath.Join(filepath.Dir(dir), runtimeVersionFloorFile)
	_ = os.WriteFile(path, []byte(version+"\n"), 0o600)
}

var runtimeVersionNumRe = regexp.MustCompile(`\d+`)

// compareRuntimeVersions 按版本号里的数字序比较。
// 无数字一侧视为「更老」：此前任一侧无数字都按相等，清单元数据被改成无数字字符串即可绕过地板、
// 或写成 bun999… 把地板毒到合法版本永远够不着；现在无数字相对有数字恒判负，地板只在拿到可比版本时推进。
func compareRuntimeVersions(a, b string) int {
	na := runtimeVersionNumbers(a)
	nb := runtimeVersionNumbers(b)
	if len(na) == 0 && len(nb) == 0 {
		return strings.Compare(a, b)
	}
	if len(na) == 0 {
		return -1
	}
	if len(nb) == 0 {
		return 1
	}
	for i := 0; i < len(na) || i < len(nb); i++ {
		var x, y int
		if i < len(na) {
			x = na[i]
		}
		if i < len(nb) {
			y = nb[i]
		}
		if x != y {
			if x < y {
				return -1
			}
			return 1
		}
	}
	return 0
}

func runtimeVersionNumbers(v string) []int {
	fields := runtimeVersionNumRe.FindAllString(v, -1)
	out := make([]int, 0, len(fields))
	for _, f := range fields {
		// 饱和累加：超长数字段直接乘加会溢出成负数干扰比较，钳到一个足够大的上限即可保持序关系
		n := 0
		for _, r := range f {
			if n > 1<<60 {
				n = 1 << 62
				continue
			}
			n = n*10 + int(r-'0')
		}
		out = append(out, n)
	}
	return out
}

// reconcileRuntimeDir 启动时对账中断的目录替换：swapDir 两次 rename 之间被杀进程/断电会留下
// 「目标缺失、.old 完整」或残留 staging。目标不在但有完整 .old 时恢复之；残留 staging 直接清掉。
func reconcileRuntimeDir(dir string) {
	parent := filepath.Dir(dir)
	if !hasRuntimeBin(dir) {
		if olds, err := filepath.Glob(filepath.Join(parent, filepath.Base(dir)+".old-*")); err == nil {
			for _, old := range olds {
				if hasRuntimeBin(old) {
					_ = os.Rename(old, dir)
					break
				}
			}
		}
	}
	if staging, err := filepath.Glob(filepath.Join(parent, ".runtime-staging-*")); err == nil {
		for _, path := range staging {
			_ = os.RemoveAll(path)
		}
	}
	_ = os.RemoveAll(filepath.Join(parent, ".runtime-staging"))
}

// hasRuntimeBin 报告 dir 里有没有 bun 可执行文件（名字按平台不同）。
func hasRuntimeBin(dir string) bool {
	name := "bun"
	if runtime.GOOS == "windows" {
		name = "bun.exe"
	}
	info, err := os.Stat(filepath.Join(dir, name))
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

// fetchVerifiedManifest 拉取清单原文并验整份签名；任何验不过都拒绝信任（调用方据此中止更新）。
func fetchVerifiedManifest(ctx context.Context, url string, publicKey ed25519.PublicKey) (*manifest, error) {
	if err := checkDownloadURL(url); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	res, err := safeDownloadClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("更新清单: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("更新清单: %s", res.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return nil, fmt.Errorf("更新清单: %w", err)
	}
	doc, err := verifyManifestSignature(raw, publicKey)
	if err != nil {
		return nil, err
	}
	if doc.SchemaVersion > 1 {
		return nil, fmt.Errorf("更新清单的 schemaVersion %d 比客户端新", doc.SchemaVersion)
	}
	return doc, nil
}

// verifyReleaseManifest 确认 Wails 拿到的 Release 与我们验过签的清单是同一版本（防重排旧产物冒充新版）。
func (s *Service) verifyReleaseManifest(ctx context.Context, releaseVersion string) error {
	if len(s.publicKey) != ed25519.PublicKeySize || s.manifestURL == "" {
		return errors.New("没有配置更新公钥/清单地址，拒绝安装未验签更新")
	}
	doc, err := fetchVerifiedManifest(ctx, s.manifestURL, s.publicKey)
	if err != nil {
		return err
	}
	if strings.TrimPrefix(doc.Version, "v") != strings.TrimPrefix(releaseVersion, "v") {
		return fmt.Errorf("更新清单版本 %s 与检查到的发布版本 %s 不一致，拒绝安装", doc.Version, releaseVersion)
	}
	s.mu.Lock()
	s.verifiedVersion = doc.Version
	s.mu.Unlock()
	return nil
}

// safeDownloadClient 逐跳复查重定向：每跳都过 checkDownloadURL，且禁止 https→http 降级
// （DefaultClient 自动跟随重定向只查初始 URL，可被跳到明文 http 或回环地址）。
func safeDownloadClient() *http.Client {
	return &http.Client{
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("重定向次数过多")
			}
			if err := checkDownloadURL(req.URL.String()); err != nil {
				return err
			}
			if via[0].URL.Scheme == "https" && req.URL.Scheme == "http" {
				return errors.New("拒绝 https 到 http 的降级重定向")
			}
			return nil
		},
	}
}

// fetchManifest 拉 runtime 清单走同一条整份验签路径（未签名/被篡改的清单一律不认，
// 否则改清单里的 runtime version 就能配合旧签名 zip 绕版本地板）。
func fetchManifest(ctx context.Context, url string, publicKey ed25519.PublicKey) (*manifest, error) {
	return fetchVerifiedManifest(ctx, url, publicKey)
}

func pickArtifact(list []manifestArtifact, goos, goarch string) (manifestArtifact, bool) {
	for _, a := range list {
		if a.Platform == goos && a.Arch == goarch {
			return a, true
		}
	}
	return manifestArtifact{}, false
}

// installRuntime 下载、验签、解包并整目录替换 dir。
//
// 顺序是刻意的：先在新目录里解好，再改名换上去——解包到一半失败时，
// 用户手上的运行时仍然是完整的那一份。
func installRuntime(ctx context.Context, a manifestArtifact, version, dir string, publicKey ed25519.PublicKey) error {
	if a.URL == "" {
		return errors.New("运行时产物没有下载地址")
	}

	parent := filepath.Dir(dir)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return err
	}
	// 下载到同卷的临时文件：后面的解包与替换都在同一块盘上完成
	blob, err := os.CreateTemp(parent, ".runtime-download-*")
	if err != nil {
		return err
	}
	blobPath := blob.Name()
	defer os.Remove(blobPath)

	sum, err := downloadTo(ctx, a.URL, blob, a.Size)
	closeErr := blob.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err := verifyArtifact(a, sum, publicKey); err != nil {
		return err
	}

	var stagingSuffix [3]byte
	if _, err := rand.Read(stagingSuffix[:]); err != nil {
		return err
	}
	staging := filepath.Join(parent, ".runtime-staging-"+hex.EncodeToString(stagingSuffix[:]))
	if err := unzipRuntime(blobPath, staging); err != nil {
		os.RemoveAll(staging)
		return err
	}
	// 包内 VERSION 是签名覆盖到的字节事实：清单声明版本必须与之逐字一致才认。
	// 此前直接拿清单 version 覆盖写 VERSION，能改清单者把旧合法签名 zip 配任意大版本号投毒地板/绕过比对。
	zipVersion := RuntimeVersionIn(staging)
	if zipVersion != "" && zipVersion != version {
		os.RemoveAll(staging)
		return fmt.Errorf("运行时包内版本 %q 与清单声明 %q 不一致，拒绝安装", zipVersion, version)
	}
	if zipVersion == "" {
		if err := os.WriteFile(filepath.Join(staging, runtimeVersionFile), []byte(version+"\n"), 0o644); err != nil {
			os.RemoveAll(staging)
			return err
		}
	}
	if !hasRuntimeBin(staging) {
		os.RemoveAll(staging)
		return errors.New("运行时包里没有 bun 可执行文件")
	}
	return swapDir(staging, dir)
}

// maxRuntimeDownloadBytes 运行时包下载的绝对上限（expectedSize 未知时用）。
const maxRuntimeDownloadBytes = 1 << 30

// downloadTo 把 url 的内容写进 f，返回 sha256。
// expectedSize>0 时用它做流式限长并核对字节数；验签在下载之后才做，
// 没有上限时托管方可用无穷流在验签前打满磁盘。
func downloadTo(ctx context.Context, url string, f *os.File, expectedSize int64) ([sha256.Size]byte, error) {
	var zero [sha256.Size]byte
	if err := checkDownloadURL(url); err != nil {
		return zero, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	// 期望大小同样受绝对上限约束：清单里 Size 是未签名可改字段，天文数字不能当限长放行无限流
	if expectedSize > maxRuntimeDownloadBytes {
		return zero, fmt.Errorf("清单声明的下载大小 %d 超过上限", expectedSize)
	}
	var limit int64 = maxRuntimeDownloadBytes
	if expectedSize > 0 {
		limit = expectedSize
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return zero, err
	}
	res, err := safeDownloadClient().Do(req)
	if err != nil {
		return zero, fmt.Errorf("下载运行时: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return zero, fmt.Errorf("下载运行时: %s", res.Status)
	}
	if res.ContentLength > limit {
		return zero, fmt.Errorf("下载内容声明大小 %d 超过上限 %d", res.ContentLength, limit)
	}
	h := sha256.New()
	written, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(res.Body, limit+1))
	if err != nil {
		return zero, fmt.Errorf("下载运行时: %w", err)
	}
	if written > limit {
		return zero, errors.New("下载内容超过大小上限")
	}
	if expectedSize > 0 && written != expectedSize {
		return zero, fmt.Errorf("下载内容大小 %d 与清单声明的 %d 不符", written, expectedSize)
	}
	var sum [sha256.Size]byte
	copy(sum[:], h.Sum(nil))
	return sum, nil
}

// checkDownloadURL 远端地址强制 https；仅回环地址允许 http（本地测试与自建源）。
func checkDownloadURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("下载地址非法: %w", err)
	}
	if u.Scheme == "https" {
		return nil
	}
	if u.Scheme == "http" && isLoopbackURLHost(u.Hostname()) {
		return nil
	}
	return fmt.Errorf("拒绝非 https 下载地址: %s", u.Scheme)
}

func isLoopbackURLHost(host string) bool {
	host = strings.Trim(host, "[]")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	return host == "127.0.0.1" || host == "::1"
}

// verifyArtifact 检查摘要与签名（签名对象就是 digest，与应用包同一约定）。
func verifyArtifact(a manifestArtifact, sum [sha256.Size]byte, publicKey ed25519.PublicKey) error {
	if !strings.EqualFold(a.DigestAlgo, "sha256") || !strings.EqualFold(a.SignatureAlgo, "ed25519") {
		return fmt.Errorf("运行时的摘要/签名算法不认识（%s/%s）", a.DigestAlgo, a.SignatureAlgo)
	}
	want, err := base64.StdEncoding.DecodeString(strings.TrimSpace(a.Digest))
	if err != nil || len(want) != sha256.Size {
		return errors.New("运行时的摘要不是合法的 sha256")
	}
	if !strings.EqualFold(hex.EncodeToString(sum[:]), hex.EncodeToString(want)) {
		return errors.New("运行时包与清单里的摘要不符")
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(a.Signature))
	if err != nil || len(sig) != ed25519.SignatureSize {
		return errors.New("运行时的签名格式不对")
	}
	if !ed25519.Verify(publicKey, want, sig) {
		return errors.New("运行时的签名校验失败")
	}
	return nil
}

// unzipRuntime 把 zip 里的 runtime/ 目录展开到 dst（dst 就是解出来的 runtime 根）。
// 任何越界路径（".."、绝对路径、符号链接）都拒绝：这是从网上下来的包。
func unzipRuntime(archivePath, dst string) error {
	zr, err := zip.OpenReader(archivePath)
	if err != nil {
		return fmt.Errorf("运行时包不是有效的 zip: %w", err)
	}
	defer zr.Close()

	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	if len(zr.File) > maxRuntimeZipEntries {
		return fmt.Errorf("运行时包条目数超过上限")
	}
	var totalUnpacked int64
	for _, f := range zr.File {
		name := filepath.ToSlash(f.Name)
		if !strings.HasPrefix(name, "runtime/") {
			continue // 只认 runtime/ 下的一切
		}
		rel := strings.TrimPrefix(name, "runtime/")
		if rel == "" {
			continue
		}
		if strings.Contains(rel, "..") || strings.HasPrefix(rel, "/") || filepath.IsAbs(rel) {
			return fmt.Errorf("运行时包里有越界路径: %s", f.Name)
		}
		if f.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("运行时包里不接受符号链接: %s", f.Name)
		}
		target := filepath.Join(dst, filepath.FromSlash(rel))
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		written, err := writeZipEntry(f, target)
		if err != nil {
			return err
		}
		totalUnpacked += written
		if totalUnpacked > maxRuntimeUnpackedBytes {
			return fmt.Errorf("运行时包解压后超过上限")
		}
	}
	return nil
}

const (
	maxRuntimeZipEntries    = 20000
	maxRuntimeUnpackedBytes = 2 << 30
)

func writeZipEntry(f *zip.File, target string) (int64, error) {
	rc, err := f.Open()
	if err != nil {
		return 0, err
	}
	defer rc.Close()
	mode := f.Mode().Perm()
	if mode == 0 {
		mode = 0o644
	}
	out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		return 0, err
	}
	expected := int64(f.UncompressedSize64)
	var limit int64 = maxRuntimeUnpackedBytes
	if expected > 0 && expected < limit {
		limit = expected
	}
	written, err := io.Copy(out, io.LimitReader(rc, limit+1))
	if err != nil {
		out.Close()
		return 0, err
	}
	if err := out.Close(); err != nil {
		return 0, err
	}
	if written > limit {
		return written, fmt.Errorf("zip 条目 %s 超过大小上限", f.Name)
	}
	if expected > 0 && written != expected {
		return written, fmt.Errorf("zip 条目 %s 解压不完整（%d/%d）", f.Name, written, expected)
	}
	return written, nil
}

// swapDir 用 staging 换掉 dir：先把旧的挪开（Windows 上目录不能直接覆盖），
// 换不上就把旧的放回去。任何时刻 dir 都是完整的——要么旧的，要么新的。
func swapDir(staging, dir string) error {
	// .old 用唯一名：固定名在 Windows 上被占用删不掉时会让之后每次更新都卡在这里；唯一名绕行，残留由对账清理
	var suffix [3]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return err
	}
	old := dir + ".old-" + hex.EncodeToString(suffix[:])
	hadOld := false
	if _, err := os.Stat(dir); err == nil {
		if err := os.Rename(dir, old); err != nil {
			return fmt.Errorf("腾出运行时目录失败: %w", err)
		}
		hadOld = true
	}
	if err := os.Rename(staging, dir); err != nil {
		if hadOld {
			_ = os.Rename(old, dir)
		}
		return fmt.Errorf("换上新的运行时失败: %w", err)
	}
	if hadOld {
		_ = os.RemoveAll(old)
	}
	return nil
}
