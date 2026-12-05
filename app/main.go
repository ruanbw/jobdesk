package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"bossapp/internal/api"
	"bossapp/internal/appcfg"
	"bossapp/internal/chat"
	"bossapp/internal/config"
	"bossapp/internal/greet"
	"bossapp/internal/llm"
	"bossapp/internal/store"
	"bossapp/internal/update"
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
	store     *store.Store
	cfg       *config.Config
	providers *appcfg.ProviderStore
}

func (d *DataService) Jobs(limit int) ([]store.Job, error) { return d.store.ListJobs(limit) }

// ClientLog 收前端异常，写进 app 日志，便于排查界面问题
func (d *DataService) ClientLog(message string) {
	log.Printf("CLIENT: %s", message)
}

func (d *DataService) Resume() (*store.Resume, error) { return d.store.LatestResume() }

func greetFunc(st *store.Store, providers *appcfg.ProviderStore) func(context.Context, store.Job) (greet.Result, error) {
	return func(ctx context.Context, job store.Job) (greet.Result, error) {
		return greet.Generate(ctx, st, providers, greet.Brief{
			Title:       job.Title,
			Company:     job.Company,
			Meta:        job.Meta,
			Tags:        job.Tags,
			Description: job.Description,
		})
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

func (c *ChatAPI) Conversations() ([]store.Conversation, error) { return c.service.Conversations() }

func (c *ChatAPI) CreateConversation(title string) (store.Conversation, error) {
	return c.service.CreateConversation(title)
}

func (c *ChatAPI) DeleteConversation(id string) error { return c.service.DeleteConversation(id) }

func (c *ChatAPI) RenameConversation(id, title string) error {
	return c.service.RenameConversation(id, title)
}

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
	return greet.Generate(context.Background(), d.store, d.providers, greet.Brief{
		Title:       job.Title,
		Company:     job.Company,
		Meta:        job.Meta,
		Tags:        job.Tags,
		Description: job.Description,
	})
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
	return d.providers.UpsertProvider(provider)
}

func (d *DataService) DeleteProvider(id string) error { return d.providers.DeleteProvider(id) }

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
		log.Fatalf("准备 ~/.boss 配置目录失败: %v", err)
	}
	providers := appcfg.NewProviderStore(paths)
	providers.MigrateFromDB(st)
	log.Printf("配置目录: %s（提供商 %s）", paths.Root, paths.Providers)

	// 扩展用的本机 API：和窗口共用同一个 store
	srv := &http.Server{
		Addr:              net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.Port)),
		Handler:           api.New(st, providers, greetFunc(st, providers)),
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("API 服务退出: %v", err)
		}
	}()

	bundled := bundledRuntimeDir()
	runtime := runtimeDir(cfg.Dir, bundled)
	if err := ensureRuntime(cfg.Dir, bundled); err != nil {
		log.Printf("警告：准备运行时失败: %v", err)
	}
	if _, err := os.Stat(filepath.Join(runtime, "bun")); err != nil {
		log.Printf("警告：找不到运行时（%s），聊天功能不可用", runtime)
	} else {
		log.Printf("运行时: %s", runtime)
	}

	var appRef *application.App

	chatService := chat.New(st, providers, runtime, nil)

	updateService, err := update.New(version, envOr("BOSS_UPDATE_URL", updateManifest), updatePublicKey,
		func(name string, payload any) {
			if appRef != nil {
				appRef.Event.Emit(name, payload)
			}
		},
		func() {
			if appRef != nil {
				appRef.Quit()
			}
		})
	if err != nil {
		log.Printf("更新功能不可用: %v", err)
	}

	app := application.New(application.Options{
		Name:        "boss",
		Description: "BOSS 岗位与简历本地库",
		Services: []application.Service{
			application.NewService(&DataService{store: st, cfg: cfg, providers: providers}),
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

	appRef = app
	chatService.SetEmitter(func(event string, payload any) {
		app.Event.Emit(event, payload)
	})

	// 本地验证/调试用：BOSS_UPDATE_AUTOCHECK=1 时启动即检查并安装
	if os.Getenv("BOSS_UPDATE_AUTOCHECK") == "1" && updateService != nil {
		go func() {
			info, err := updateService.Check(context.Background())
			if err != nil {
				log.Printf("自动检查更新失败: %v", err)
				return
			}
			if !info.Available {
				log.Printf("已是最新版本 %s", info.Current)
				return
			}
			log.Printf("发现新版本 %s，开始安装", info.Latest)
			if err := updateService.Install(context.Background()); err != nil {
				log.Printf("安装失败: %v", err)
				return
			}
			log.Printf("安装完成，重启应用")
			if err := updateService.Restart(context.Background()); err != nil {
				log.Printf("重启失败: %v", err)
			}
		}()
	}

	go runUpdateLoop(updateService, providers, app)

	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "boss",
		Width:            1100,
		Height:           780,
		BackgroundColour: application.NewRGB(22, 24, 29),
		URL:              "/",
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 40,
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
	tray.SetTooltip("boss")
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

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

// bundledRuntimeDir 找随 app 打包的运行时：优先环境变量，其次 exe 同级/上一级
func bundledRuntimeDir() string {
	if dir := os.Getenv("BOSS_RUNTIME_DIR"); dir != "" {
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
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		mode := os.FileMode(0o644)
		if info.Mode()&0o111 != 0 {
			mode = 0o755
		}
		return os.WriteFile(target, data, mode)
	})
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

// runUpdateLoop 按用户设置定时检查；开了自动下载就直接装并重启。
func runUpdateLoop(service *update.Service, providers *appcfg.ProviderStore, app *application.App) {
	if service == nil {
		return
	}
	// 启动后缓一下，别和首屏加载抢资源
	time.Sleep(20 * time.Second)

	for {
		settings := providers.LoadSettings()
		if settings.AutoCheck {
			info, err := service.Check(context.Background())
			switch {
			case err != nil:
				log.Printf("检查更新失败: %v", err)
			case info.Available:
				log.Printf("发现新版本 %s（自动下载=%v）", info.Latest, settings.AutoDownload)
				app.Event.Emit("boss:update:available", info)
				if settings.AutoDownload {
					if err := service.Install(context.Background()); err != nil {
						log.Printf("自动安装失败: %v", err)
					} else {
						log.Printf("自动安装完成，重启应用")
						if err := service.Restart(context.Background()); err != nil {
							log.Printf("重启失败: %v", err)
						}
						return
					}
				}
			}
		}
		// 每轮重新读设置，改频率下一轮生效
		time.Sleep(time.Duration(settings.IntervalHours) * time.Hour)
	}
}
