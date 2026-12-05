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
	"bossapp/internal/chat"
	"bossapp/internal/config"
	"bossapp/internal/greet"
	"bossapp/internal/llm"
	"bossapp/internal/store"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/appicon.png
var appIcon []byte

// DataService 直接读同一个 SQLite，窗口里不留第二套数据来源
type DataService struct {
	store *store.Store
	cfg   *config.Config
}

func (d *DataService) Jobs(limit int) ([]store.Job, error) { return d.store.ListJobs(limit) }

func (d *DataService) Resume() (*store.Resume, error) { return d.store.LatestResume() }

func greetFunc(st *store.Store) func(context.Context, store.Job) (greet.Result, error) {
	return func(ctx context.Context, job store.Job) (greet.Result, error) {
		return greet.Generate(ctx, st, greet.Brief{
			Title:       job.Title,
			Company:     job.Company,
			Meta:        job.Meta,
			Tags:        job.Tags,
			Description: job.Description,
		})
	}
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

func (c *ChatAPI) AgentInfo() (chat.AgentInfo, error) { return c.service.Info() }

func (c *ChatAPI) SaveMCP(text string) error { return c.service.SaveMCP(text) }

func (c *ChatAPI) OpenDir(path string) error { return c.service.OpenDir(path) }

func (c *ChatAPI) RestartAgent() error { return c.service.Restart() }

// GenerateGreeting 给窗口用的绑定方法（同一条生成链路）
func (d *DataService) GenerateGreeting(job store.Job) (greet.Result, error) {
	return greet.Generate(context.Background(), d.store, greet.Brief{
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

func (d *DataService) Providers() ([]store.Provider, error) { return d.store.ListProviders() }

func (d *DataService) SaveProvider(provider store.Provider) (store.Provider, error) {
	if provider.DefaultModel != "" && !llm.IsChatModel(provider.DefaultModel) {
		return provider, fmt.Errorf("%s 是生图/视频/语音类模型，不能作为默认对话模型", provider.DefaultModel)
	}
	return d.store.UpsertProvider(provider)
}

func (d *DataService) DeleteProvider(id string) error { return d.store.DeleteProvider(id) }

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

	// 扩展用的本机 API：和窗口共用同一个 store
	srv := &http.Server{
		Addr:              net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.Port)),
		Handler:           api.New(st, greetFunc(st)),
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("API 服务退出: %v", err)
		}
	}()

	runtime := runtimeDir()
	if _, err := os.Stat(filepath.Join(runtime, "bun")); err != nil {
		log.Printf("警告：找不到打包的运行时（%s），聊天功能不可用", runtime)
	} else {
		log.Printf("运行时: %s", runtime)
	}

	chatService := chat.New(st, runtime, cfg.Dir, nil)

	app := application.New(application.Options{
		Name:        "boss",
		Description: "BOSS 岗位与简历本地库",
		Services: []application.Service{
			application.NewService(&DataService{store: st, cfg: cfg}),
			application.NewService(&ChatAPI{service: chatService}),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			// 关窗不退出，收进托盘继续接收扩展数据
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
	})

	chatService.SetEmitter(func(event string, payload any) {
		app.Event.Emit(event, payload)
	})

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

// runtimeDir 找随 app 打包的 bun + pi：优先环境变量，其次 exe 同级/上一级
func runtimeDir() string {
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
