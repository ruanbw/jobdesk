package main

import (
	"context"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/pkg/browser"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"jobdesk/internal/api"
	"jobdesk/internal/appcfg"
	"jobdesk/internal/chat"
	"jobdesk/internal/config"
	"jobdesk/internal/greet"
	"jobdesk/internal/llm"
	"jobdesk/internal/resume"
	"jobdesk/internal/store"
	"jobdesk/internal/update"
)

// 编译期注入：-X main.version=... -X main.updatePublicKey=...
var (
	version         = "0.1.0"
	updatePublicKey = "" // ed25519 公钥（base64），为空时只校验 sha256
	updateManifest  = "https://raw.githubusercontent.com/ruanbw/boss/main/updates/latest.json"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/appicon.png
var appIcon []byte

// DataService 直接读同一个 SQLite，窗口里不留第二套数据来源
type DataService struct {
	store            *store.Store
	cfg              *config.Config
	providers        *appcfg.ProviderStore
	onProviderChange func()
}

func (d *DataService) Jobs(limit int) ([]store.Job, error) { return d.store.ListJobs(limit) }

// ClientLog 收前端异常，写进 app 日志，便于排查界面问题
func (d *DataService) ClientLog(message string) {
	log.Printf("CLIENT: %s", message)
}

const maxResumeImportBytes = 10 << 20 // 10MB

func (d *DataService) Resume() (*store.Resume, error) { return d.store.LatestResume() }

func (d *DataService) Resumes() ([]store.Resume, error) { return d.store.ListResumes() }

// ImportResume 导入本地 PDF / Markdown / 纯文本简历（最大 10MB），解析入库并设为当前使用版本。
func (d *DataService) ImportResume(filename string, contentBase64 string, label string) (*store.Resume, error) {
	filename = strings.TrimSpace(filename)
	if filename == "" {
		return nil, errors.New("文件名不能为空")
	}
	payload := strings.TrimSpace(contentBase64)
	if payload == "" {
		return nil, errors.New("文件内容不能为空")
	}
	// 兼容 FileReader.readAsDataURL 产出的 data:...;base64, 前缀
	if strings.HasPrefix(payload, "data:") {
		if idx := strings.Index(payload, ","); idx >= 0 {
			payload = payload[idx+1:]
		}
	}
	payload = strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' || r == ' ' || r == '\t' {
			return -1
		}
		return r
	}, payload)
	if base64.StdEncoding.DecodedLen(len(payload)) > maxResumeImportBytes+3 {
		return nil, errors.New("简历文件超过 10MB 大小限制")
	}

	raw, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		raw, err = base64.RawStdEncoding.DecodeString(payload)
		if err != nil {
			return nil, fmt.Errorf("解码文件内容失败: %w", err)
		}
	}
	if len(raw) == 0 {
		return nil, errors.New("文件内容为空")
	}
	if len(raw) > maxResumeImportBytes {
		return nil, errors.New("简历文件超过 10MB 大小限制")
	}

	parsed, err := resume.Parse(filename, raw, label)
	if err != nil {
		return nil, err
	}
	saved, err := d.store.SaveResumeWithID(parsed)
	if err != nil {
		return nil, err
	}
	if err := d.store.Prune(time.Now()); err != nil {
		log.Printf("导入简历后清理旧快照失败: %v", err)
	}
	return saved, nil
}

func (d *DataService) SetActiveResume(id int64) error { return d.store.SetActiveResume(id) }

func (d *DataService) DeleteResume(id int64) error { return d.store.DeleteResume(id) }

// ---- 简历模板：结构化内容 + PDF 导出 ----

// ResumeTemplates 返回全部简历模板（最近编辑在前）。
func (d *DataService) ResumeTemplates() ([]store.ResumeTemplate, error) {
	return d.store.ListResumeTemplates()
}

// SaveResumeTemplate 新建或更新简历模板。
func (d *DataService) SaveResumeTemplate(tpl store.ResumeTemplate) (*store.ResumeTemplate, error) {
	return d.store.SaveResumeTemplate(tpl)
}

// DeleteResumeTemplate 删除简历模板。
func (d *DataService) DeleteResumeTemplate(id int64) error {
	return d.store.DeleteResumeTemplate(id)
}

// SaveResumeVersion 把编辑器里的结构化内容存为一版新简历，并设为当前使用。
func (d *DataService) SaveResumeVersion(doc store.TemplateDoc) (*store.Resume, error) {
	if !doc.HasContent() {
		return nil, errors.New("简历内容为空，无法保存")
	}
	saved, err := d.store.SaveResumeWithID(resume.DocToResume(doc))
	if err != nil {
		return nil, err
	}
	if err := d.store.Prune(time.Now()); err != nil {
		log.Printf("保存简历版本后清理旧快照失败: %v", err)
	}
	return saved, nil
}

// ExportResumePDF 把模板内容渲染为 A4 PDF 写入「下载」目录，返回完整路径。
func (d *DataService) ExportResumePDF(doc store.TemplateDoc) (string, error) {
	raw, err := resume.ExportPDF(doc)
	if err != nil {
		return "", err
	}
	dir, err := downloadsDir()
	if err != nil {
		return "", err
	}
	name := sanitizeFileName(doc.Name)
	if name == "" {
		name = "简历"
	}
	path := filepath.Join(dir, fmt.Sprintf("%s-%s.pdf", name, time.Now().Format("20060102-150405")))
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		return "", fmt.Errorf("写入 PDF 失败: %w", err)
	}
	return path, nil
}

// OpenPath 用系统默认程序打开导出好的文件。
func (d *DataService) OpenPath(path string) error {
	clean := filepath.Clean(strings.TrimSpace(path))
	if clean == "" || clean == "." {
		return errors.New("文件路径为空")
	}
	if _, err := os.Stat(clean); err != nil {
		return fmt.Errorf("文件不存在: %w", err)
	}
	return browser.OpenFile(clean)
}

func downloadsDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(home, "Downloads")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

// sanitizeFileName 去掉文件名里不适合落盘的字符，保留中文与常见符号。
func sanitizeFileName(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return ""
	}
	replacer := strings.NewReplacer("/", "-", "\\", "-", ":", "-", "*", "", "?", "", "\"", "", "<", "", ">", "", "|", "-")
	out := strings.TrimSpace(replacer.Replace(trimmed))
	if runes := []rune(out); len(runes) > 40 {
		out = string(runes[:40])
	}
	return out
}

// ---- 求职进度：阶段、备注、保留与投递漏斗 ----

func (d *DataService) UpdateJobStage(jobID, stage string) error {
	return d.store.UpdateJobStage(jobID, stage, 0)
}

func (d *DataService) UpdateJobNote(jobID, note string) error {
	return d.store.UpdateJobNote(jobID, note)
}

func (d *DataService) SetJobPinned(jobID string, pinned bool) error {
	return d.store.SetJobPinned(jobID, pinned)
}

func (d *DataService) JobEvents(jobID string) ([]store.JobEvent, error) {
	return d.store.ListJobEvents(jobID)
}

func (d *DataService) Funnel() (store.Funnel, error) { return d.store.Funnel() }

func greetFunc(st *store.Store, providers *appcfg.ProviderStore) func(context.Context, store.Job) (greet.Result, error) {
	return func(ctx context.Context, job store.Job) (greet.Result, error) {
		return greet.Generate(ctx, st, providers, greet.Brief{
			JobID:       job.ID,
			Title:       job.Title,
			Company:     job.Company,
			Meta:        job.Meta,
			Tags:        job.Tags,
			Description: job.Description,
		})
	}
}

func greetWithOptionsFunc(st *store.Store, providers *appcfg.ProviderStore) func(context.Context, store.Job, greet.Options) (greet.Result, error) {
	return func(ctx context.Context, job store.Job, opts greet.Options) (greet.Result, error) {
		return greet.GenerateWithOptions(ctx, st, providers, greet.Brief{
			JobID:       job.ID,
			Title:       job.Title,
			Company:     job.Company,
			Meta:        job.Meta,
			Tags:        job.Tags,
			Description: job.Description,
		}, opts)
	}
}

func replyFunc(st *store.Store, providers *appcfg.ProviderStore) func(context.Context, greet.ReplyRequest) (greet.ReplyResult, error) {
	return func(ctx context.Context, req greet.ReplyRequest) (greet.ReplyResult, error) {
		return greet.GenerateReply(ctx, st, providers, req)
	}
}

// UpdateAPI 是给前端的更新接口
type UpdateAPI struct {
	service   *update.Service
	providers *appcfg.ProviderStore
	version   string
}

func (u *UpdateAPI) Version() string { return u.version }

func (u *UpdateAPI) Check() (update.Info, error) {
	if u.service == nil {
		return update.Info{Current: u.version}, errors.New("更新功能未启用")
	}
	return u.service.Check(context.Background())
}

func (u *UpdateAPI) Install() error {
	if u.service == nil {
		return errors.New("更新功能未启用")
	}
	return u.service.Install(context.Background())
}

func (u *UpdateAPI) Settings() appcfg.Settings { return u.providers.LoadSettings() }

func (u *UpdateAPI) SaveSettings(settings appcfg.Settings) error {
	return u.providers.SaveSettings(settings)
}

func (u *UpdateAPI) State() string {
	if u.service == nil {
		return "unconfigured"
	}
	return u.service.State()
}

// ChatAPI 是给前端的聊天接口，只暴露需要的方法
type ChatAPI struct {
	service *chat.Service
}

func (c *ChatAPI) Sessions() ([]chat.Session, error) { return c.service.Sessions() }

func (c *ChatAPI) NewSession() (chat.Session, error) { return c.service.NewSession() }

func (c *ChatAPI) NewJobSession(jobID string) (chat.Session, error) {
	return c.service.NewJobSession(jobID)
}

func (c *ChatAPI) ContextSummary() (chat.ContextSummary, error) {
	return c.service.ContextSummary()
}

func (c *ChatAPI) DeleteSession(id string) error { return c.service.DeleteSession(id) }

func (c *ChatAPI) History(id string) (json.RawMessage, error) { return c.service.History(id) }

func (c *ChatAPI) Send(id, text string) error { return c.service.Send(id, text) }

func (c *ChatAPI) Stop(id string) error { return c.service.Stop(id) }

func (c *ChatAPI) Models(id string) ([]chat.ModelOption, error) { return c.service.Models(id) }

func (c *ChatAPI) SetModel(id, provider, modelID string) error {
	return c.service.SetModel(id, provider, modelID)
}

func (c *ChatAPI) Thinking(id string) (map[string]any, error) {
	levels, current, model, err := c.service.Thinking(id)
	if err != nil {
		return nil, err
	}
	return map[string]any{"levels": levels, "current": current, "model": model}, nil
}

func (c *ChatAPI) SetThinking(id, level string) error { return c.service.SetThinking(id, level) }

func (c *ChatAPI) ChatPrompt() string { return c.service.ChatPrompt() }

func (c *ChatAPI) SaveChatPrompt(text string) error { return c.service.SaveChatPrompt(text) }

func (c *ChatAPI) AgentInfo() (chat.AgentInfo, error) { return c.service.Info() }

func (c *ChatAPI) SaveMCP(text string) error { return c.service.SaveMCP(text) }

func (c *ChatAPI) OpenDir(path string) error { return c.service.OpenDir(path) }

func (c *ChatAPI) RestartAgent() error { return c.service.Restart() }

// GenerateGreeting 给窗口用的绑定方法（同一条生成链路）
func (d *DataService) GenerateGreeting(job store.Job) (greet.Result, error) {
	return d.GenerateGreetingWithOptions(job, greet.Options{})
}

// GenerateGreetingWithOptions 给窗口用的带偏好选项的打招呼语生成方法
func (d *DataService) GenerateGreetingWithOptions(job store.Job, opts greet.Options) (greet.Result, error) {
	return greet.GenerateWithOptions(context.Background(), d.store, d.providers, greet.Brief{
		JobID:       job.ID,
		Title:       job.Title,
		Company:     job.Company,
		Meta:        job.Meta,
		Tags:        job.Tags,
		Description: job.Description,
	}, opts)
}

// Catalog 返回内置的平台目录（来自 models.dev 快照）
func (d *DataService) Catalog() map[string]any {
	return map[string]any{"syncedAt": llm.CatalogSyncedAt(), "providers": llm.Presets()}
}

func (d *DataService) Providers() ([]store.Provider, error) { return d.providers.ListProviders() }

func (d *DataService) SaveProvider(provider store.Provider) (store.Provider, error) {
	if provider.DefaultModel != "" && !llm.IsChatModel(provider.DefaultModel) {
		return provider, fmt.Errorf("%s 是生图/视频/语音类模型，不能作为默认对话模型", provider.DefaultModel)
	}
	saved, err := d.providers.UpsertProvider(provider)
	if err == nil && d.onProviderChange != nil {
		d.onProviderChange()
	}
	return saved, err
}

func (d *DataService) DeleteProvider(id string) error {
	if err := d.providers.DeleteProvider(id); err != nil {
		return err
	}
	if d.onProviderChange != nil {
		d.onProviderChange()
	}
	return nil
}

// FetchModels 用平台自己的协议现拉模型列表
func (d *DataService) FetchModels(kind, baseURL, apiKey string) ([]string, error) {
	return llm.FetchModels(context.Background(), kind, baseURL, apiKey)
}

// Connection 给前端展示扩展该怎么配
func (d *DataService) Connection() map[string]string {
	return map[string]string{
		"baseUrl": "http://127.0.0.1:" + strconv.Itoa(d.cfg.Port),
		"dbPath":  d.cfg.DBPath,
	}
}

func main() {
	cfg, err := config.Load(7382)
	if err != nil {
		log.Fatalf("加载配置失败: %v", err)
	}

	st, err := store.Open(cfg.DBPath)
	if err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}
	defer st.Close()
	if err := st.Prune(time.Now()); err != nil {
		log.Printf("清理旧数据失败: %v", err)
	}

	paths, err := appcfg.Resolve()
	if err != nil {
		log.Fatalf("准备 ~/.jobdesk 配置目录失败: %v", err)
	}
	providers := appcfg.NewProviderStore(paths)
	providers.MigrateFromDB(st)
	log.Printf("配置目录: %s（提供商 %s）", paths.Root, paths.Providers)

	var appRef atomic.Pointer[application.App]

	// 扩展用的本机 API：和窗口共用同一个 store
	srv := &http.Server{
		Addr: net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.Port)),
		Handler: api.New(st, providers, greetFunc(st, providers),
			api.WithGreetWithOptions(greetWithOptionsFunc(st, providers)),
			api.WithReply(replyFunc(st, providers)),
			api.WithOnThemeChange(func(theme string) {
				if a := appRef.Load(); a != nil {
					a.Event.Emit("boss:settings:theme", theme)
				}
			}),
			api.WithOnFilterRulesChange(func(rules appcfg.FilterRules) {
				if a := appRef.Load(); a != nil {
					a.Event.Emit("boss:settings:filterRules", rules)
				}
			}),
		),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("API 服务退出: %v", err)
		}
	}()

	bundled := bundledRuntimeDir()
	// 先把打包运行时复制到 app data，再解析实际运行时目录，保证首次启动即用独立副本
	if err := ensureRuntime(cfg.Dir, bundled); err != nil {
		log.Printf("警告：准备运行时失败: %v", err)
	}
	runtime := runtimeDir(cfg.Dir, bundled)
	if _, err := os.Stat(filepath.Join(runtime, "bun")); err != nil {
		log.Printf("警告：找不到运行时（%s），聊天功能不可用", runtime)
	} else {
		log.Printf("运行时: %s", runtime)
	}

	chatService := chat.New(providers, runtime, nil)
	chatService.SetStore(st)

	updateService, err := update.New(version, envOr("JOBDESK_UPDATE_URL", updateManifest), updatePublicKey,
		func(name string, payload any) {
			if a := appRef.Load(); a != nil {
				a.Event.Emit(name, payload)
			}
		},
		func() {
			if a := appRef.Load(); a != nil {
				a.Quit()
			}
		})
	if err != nil {
		log.Printf("更新功能不可用: %v", err)
	}

	app := application.New(application.Options{
		Name:        "JobDesk",
		Description: "BOSS 岗位与简历本地库",
		Services: []application.Service{
			application.NewService(&DataService{
				store:            st,
				cfg:              cfg,
				providers:        providers,
				onProviderChange: func() { _ = chatService.Restart() },
			}),
			application.NewService(&ChatAPI{service: chatService}),
			application.NewService(&UpdateAPI{service: updateService, providers: providers, version: version}),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			// 关窗不退出，收进托盘继续接收扩展数据
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
	})

	appRef.Store(app)
	chatService.SetEmitter(func(event string, payload any) {
		app.Event.Emit(event, payload)
	})

	loopCtx, stopLoop := context.WithCancel(context.Background())
	defer stopLoop()

	// 本地验证/调试用：JOBDESK_UPDATE_AUTOCHECK=1 时启动即检查并安装
	if os.Getenv("JOBDESK_UPDATE_AUTOCHECK") == "1" && updateService != nil {
		go func() {
			info, err := updateService.Check(loopCtx)
			if err != nil {
				log.Printf("自动检查更新失败: %v", err)
				return
			}
			if !info.Available {
				log.Printf("已是最新版本 %s", info.Current)
				return
			}
			log.Printf("发现新版本 %s，开始安装", info.Latest)
			if err := updateService.Install(loopCtx); err != nil {
				log.Printf("安装失败: %v", err)
				return
			}
			log.Printf("安装完成，重启应用")
			if err := updateService.Restart(loopCtx); err != nil {
				log.Printf("重启失败: %v", err)
			}
		}()
	}

	go runUpdateLoop(loopCtx, updateService, providers, app)

	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "JobDesk · 求职台",
		Width:            1100,
		Height:           780,
		BackgroundColour: application.NewRGB(22, 24, 29),
		URL:              "/",
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 52,
			Backdrop:                application.MacBackdropTranslucent,
			TitleBar:                application.MacTitleBarHiddenInset,
		},
	})

	window.OnWindowEvent(events.Common.WindowClosing, func(e *application.WindowEvent) {
		e.Cancel()
		window.Hide()
	})

	tray := app.SystemTray.New()
	tray.SetIcon(appIcon)
	tray.SetTooltip("JobDesk · 求职台")
	trayMenu := application.NewMenu()
	trayMenu.Add("显示窗口").OnClick(func(*application.Context) {
		window.Show()
		window.Focus()
	})
	trayMenu.Add("退出").OnClick(func(*application.Context) { app.Quit() })
	tray.SetMenu(trayMenu)
	tray.AttachWindow(window)

	if err := app.Run(); err != nil {
		log.Printf("退出: %v", err)
	}

	stopLoop()
	_ = chatService.Restart()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

// bundledRuntimeDir 找随 app 打包的运行时：优先环境变量，其次 exe 同级/上一级
func bundledRuntimeDir() string {
	if dir := os.Getenv("JOBDESK_RUNTIME_DIR"); dir != "" {
		return dir
	}
	exe, err := os.Executable()
	if err != nil {
		return "runtime"
	}
	base := filepath.Dir(exe)
	for _, candidate := range []string{
		filepath.Join(base, "runtime"),
		filepath.Join(base, "..", "runtime"),
		filepath.Join(base, "..", "Resources", "runtime"),
	} {
		if _, err := os.Stat(filepath.Join(candidate, "bun")); err == nil {
			return candidate
		}
	}
	return filepath.Join(base, "runtime")
}

// runtimeDir 运行时优先用 app data 里的副本（更新只替换 .app，不动这里）
func runtimeDir(appData, bundled string) string {
	installed := filepath.Join(appData, "runtime")
	if _, err := os.Stat(filepath.Join(installed, "bun")); err == nil {
		return installed
	}
	return bundled
}

// ensureRuntime 首次启动把 bundle 里的运行时复制到 app data，供增量更新复用
func ensureRuntime(appData, bundled string) error {
	installed := filepath.Join(appData, "runtime")
	if _, err := os.Stat(filepath.Join(installed, ".ready")); err == nil {
		return nil
	}
	if _, err := os.Stat(filepath.Join(bundled, "bun")); err != nil {
		return nil // 薄包里没有运行时，等更新流程补齐
	}
	if err := os.RemoveAll(installed); err != nil {
		return err
	}
	if err := copyTree(bundled, installed); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(installed, ".ready"), []byte(version), 0o644)
}

func copyTree(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		mode := os.FileMode(0o644)
		if info.Mode()&0o111 != 0 {
			mode = 0o755
		}
		return copyFile(path, target, mode)
	})
}

func copyFile(src, dst string, mode os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

// runUpdateLoop 按用户设置定时检查；开了自动下载就直接装并重启。
func runUpdateLoop(ctx context.Context, service *update.Service, providers *appcfg.ProviderStore, app *application.App) {
	if service == nil {
		return
	}
	// 启动后缓一下，别和首屏加载抢资源
	if !sleepContext(ctx, 20*time.Second) {
		return
	}

	for {
		settings := providers.LoadSettings()
		if settings.AutoCheck {
			info, err := service.Check(ctx)
			switch {
			case err != nil:
				log.Printf("检查更新失败: %v", err)
			case info.Available:
				log.Printf("发现新版本 %s（自动下载=%v）", info.Latest, settings.AutoDownload)
				app.Event.Emit("boss:update:available", info)
				if settings.AutoDownload {
					if err := service.Install(ctx); err != nil {
						log.Printf("自动安装失败: %v", err)
					} else {
						log.Printf("自动安装完成，重启应用")
						if err := service.Restart(ctx); err != nil {
							log.Printf("重启失败: %v", err)
						}
						return
					}
				}
			}
		}
		// 每轮重新读设置，改频率下一轮生效
		if !sleepContext(ctx, time.Duration(settings.IntervalHours)*time.Hour) {
			return
		}
	}
}

func sleepContext(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
