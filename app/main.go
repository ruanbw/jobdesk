package main

import (
	"context"
	"crypto/ed25519"
	_ "embed"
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
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/pkg/browser"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/updater"

	"jobdesk/internal/agentmcp"
	"jobdesk/internal/agenttools"
	"jobdesk/internal/api"
	"jobdesk/internal/appcfg"
	"jobdesk/internal/chat"
	"jobdesk/internal/config"
	"jobdesk/internal/greet"
	"jobdesk/internal/llm"
	"jobdesk/internal/piagent"
	"jobdesk/internal/resume"
	"jobdesk/internal/store"
	"jobdesk/internal/update"
	"jobdesk/internal/updatehealth"
)

// 跨端事件名：必须与 frontend/src/events.ts 逐字一致（Wails 不做任何前缀处理，
// 名字对不上就是静默失效）。项目改名时这两处要一起改。
const (
	eventSettingsTheme       = "jobdesk:settings:theme"
	eventSettingsFilterRules = "jobdesk:settings:filterRules"
	eventUpdateAvailable     = "jobdesk:update:available"
)

// 编译期注入：-X main.version=... -X main.updatePublicKey=...
var (
	version         = "0.1.0"
	updatePublicKey = "" // ed25519 公钥（base64）；为空时不校验签名，只适用于本地调试构建，发布构建必须注入
	// 分支是 master（与 CI/Pages 触发分支一致）：指向不存在的 main 会让自动更新永久 404 且静默无更新
	updateManifest = "https://raw.githubusercontent.com/ruanbw/jobdesk/master/updates/latest.json"
)

// 前端产物在 assets_prod.go 里内嵌（仅 production tag）。

//go:embed build/appicon.png
var appIcon []byte

// DataService 直接读同一个 SQLite，窗口里不留第二套数据来源
type DataService struct {
	store            *store.Store
	cfg              *config.Config
	providers        *appcfg.ProviderStore
	onProviderChange func()
	apiToken         string
}

// APIToken 返回本机 API 连接令牌（设置页展示，用户复制到扩展设置中）。
func (d *DataService) APIToken() string { return d.apiToken }

func (d *DataService) Jobs(limit int) ([]store.Job, error) { return d.store.ListJobs(limit) }

func (d *DataService) ClientLog(message string) {
	log.Printf("CLIENT: %s", message)
}

const maxResumeImportBytes = 10 << 20 // 10MB

func (d *DataService) Resume() (*store.Resume, error) { return d.store.LatestResume() }

func (d *DataService) Resumes() ([]store.Resume, error) { return d.store.ListResumes() }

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

func (d *DataService) ResumeTemplates() ([]store.ResumeTemplate, error) {
	return d.store.ListResumeTemplates()
}

// ResumeTemplatePresets 返回 7 套内置模板：Key 为 preset:*，Style 已补全，Builtin=true。
func (d *DataService) ResumeTemplatePresets() []store.ResumeTemplate {
	return store.BuiltinTemplates()
}

func (d *DataService) SaveResumeTemplate(tpl store.ResumeTemplate) (*store.ResumeTemplate, error) {
	return d.store.SaveResumeTemplate(tpl)
}

func (d *DataService) DeleteResumeTemplate(id int64) error {
	return d.store.DeleteResumeTemplate(id)
}

// SaveResumeDesign 把模板与样式写回当前简历（不新增版本）。
func (d *DataService) SaveResumeDesign(resumeID int64, templateID string, style store.TemplateStyle) (store.Resume, error) {
	saved, err := d.store.SaveResumeDesign(resumeID, templateID, style)
	if err != nil {
		return store.Resume{}, err
	}
	return *saved, nil
}

func (d *DataService) SaveResumeVersion(doc store.TemplateDoc, templateID string, style store.TemplateStyle) (store.Resume, error) {
	if !doc.HasContent() {
		return store.Resume{}, errors.New("简历内容为空，无法保存")
	}
	resolved := store.ResolveStyle(templateID, &style)
	version := resume.DocToResume(doc)
	version.TemplateID = strings.TrimSpace(templateID)
	version.Style = &resolved
	saved, err := d.store.SaveResumeWithID(version)
	if err != nil {
		return store.Resume{}, err
	}
	if err := d.store.Prune(time.Now()); err != nil {
		log.Printf("保存简历版本后清理旧快照失败: %v", err)
	}
	return *saved, nil
}

func (d *DataService) ExportResumePDF(doc store.TemplateDoc, style store.TemplateStyle) (string, error) {
	raw, err := resume.ExportPDFWithStyle(doc, style)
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

func (d *DataService) OpenPath(path string) error {
	clean := filepath.Clean(strings.TrimSpace(path))
	if clean == "" || clean == "." {
		return errors.New("文件路径为空")
	}
	// 只允许打开导出目录（Downloads）里的普通文件：任意路径交给系统默认处理器
	// 等于允许前端（或被影响的前端）打开可执行文件/脚本。
	dir, err := downloadsDir()
	if err != nil {
		return err
	}
	resolvedDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return err
	}
	resolved, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return fmt.Errorf("文件不存在: %w", err)
	}
	rel, err := filepath.Rel(resolvedDir, resolved)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return errors.New("只允许打开导出目录中的文件")
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return fmt.Errorf("文件不存在: %w", err)
	}
	if !info.Mode().IsRegular() {
		return errors.New("只能打开普通文件")
	}
	return browser.OpenFile(resolved)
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

type UpdateAPI struct {
	service   *update.Service
	providers *appcfg.ProviderStore
	version   string
	store     *store.Store
	cfg       *config.Config
}

func (u *UpdateAPI) Version() string { return u.version }

func (u *UpdateAPI) Check() (update.Info, error) {
	if u.service == nil {
		return update.Info{Current: u.version}, errors.New("更新功能未启用")
	}
	return u.service.Check(context.Background())
}

func (u *UpdateAPI) Install() error {
	// 用户手动点安装：清掉“这个版本装不上”的记录，再给一次机会。
	if u.service != nil {
		u.service.Retry()
	}
	return installWithBackup(context.Background(), u.service, u.store, u.cfg, u.version)
}

// installWithBackup 是所有安装路径的统一收口（手动按钮、自动流程、调试环境变量）：
// 公钥门禁 + 换包前备份（失败即中止）+ 安装。调试路径此前绕过了备份直接 Install，无快照无副本可退。
func installWithBackup(ctx context.Context, service *update.Service, st *store.Store, cfg *config.Config, version string) error {
	if service == nil {
		return errors.New("更新功能未启用")
	}
	// 没有公钥时，带签名的清单会 100% 安装失败（verify.go 要求公钥），
	// 而不带 digest/signature 的清单则一个字节都不校验就装上并重启——
	// 两种结果都不该静默发生，所以直接拒绝并说清原因。
	if strings.TrimSpace(updatePublicKey) == "" {
		return errors.New("未配置更新公钥（UPDATE_PUBKEY），无法校验更新包来源，已停用更新安装")
	}
	if !prepareUpdate(st, cfg, version) {
		return errors.New("更新前备份失败，已取消安装（请先释放磁盘空间）")
	}
	return service.Install(ctx)
}

// Restart 把已经下载好的更新换进去并重启。
// 没有这一步，用户的更新包只能永远躺在临时目录里（Wails 只在 Restart 时
// 拉起替换助手），界面上的“重启应用后生效”就成了一句空话。
func (u *UpdateAPI) Restart() error {
	if u.service == nil {
		return errors.New("更新功能未启用")
	}
	return u.service.Restart(context.Background())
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

type ChatAPI struct {
	service *chat.Service
	tools   *agenttools.Bridge
	appRef  *atomic.Pointer[application.App]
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

// SendWithAttachments 发送带附件与 @ 引用岗位的消息（图片走视觉通道，文档/岗位 JD 提取为文本）。
func (c *ChatAPI) SendWithAttachments(id, text string, attachments []chat.Attachment, jobs []chat.JobRef) error {
	return c.service.SendWithAttachments(id, text, attachments, jobs)
}

// PickAttachments 由后端弹原生文件选择框并直接读取选中文件返回附件内容：
// 路径不经过前端手——此前 ReadAttachment(path) 把任意路径文件读权限暴露给前端脚本被污染后的任意调用。
// 用户在原生选择框里的「同意」与这次读取是同一次调用内完成的，前端碰不到路径。
func (c *ChatAPI) PickAttachments() ([]chat.Attachment, error) {
	app := c.appRef.Load()
	if app == nil {
		return nil, errors.New("应用尚未就绪，请稍后再试")
	}
	dlg := app.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		Title:                    "选择附件",
		CanChooseFiles:           true,
		AllowsMultipleSelection:  true,
		AllowsOtherFileTypes:     true,
		Filters: []application.FileFilter{{
			DisplayName: "图片、PDF、Word、文本",
			Pattern:     "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.pdf;*.docx;*.md;*.txt;*.csv;*.json",
		}},
	})
	paths, err := dlg.PromptForMultipleSelection()
	if err != nil {
		return nil, err
	}
	out := make([]chat.Attachment, 0, len(paths))
	for _, path := range paths {
		attachment, err := chat.ReadAttachmentFile(path)
		if err != nil {
			return nil, err
		}
		out = append(out, attachment)
	}
	return out, nil
}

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

// Commands 列出当前会话可用的斜杠命令（prompt 模板 / skills / 扩展命令）。
func (c *ChatAPI) Commands(id string) ([]chat.Command, error) { return c.service.Commands(id) }

// Compact 手动压缩当前会话上下文。
func (c *ChatAPI) Compact(id string) error { return c.service.Compact(id) }

func (c *ChatAPI) ChatPrompt() string { return c.service.ChatPrompt() }

func (c *ChatAPI) SaveChatPrompt(text string) error { return c.service.SaveChatPrompt(text) }

func (c *ChatAPI) AgentInfo() (chat.AgentInfo, error) { return c.service.Info() }

func (c *ChatAPI) SaveMCP(text string) error { return c.service.SaveMCP(text) }

func (c *ChatAPI) SetSkillEnabled(name string, enabled bool) error {
	return c.service.SetSkillEnabled(name, enabled)
}

func (c *ChatAPI) SetMCPEnabled(name string, enabled bool) error {
	return c.service.SetMCPEnabled(name, enabled)
}

// BindDesign 把前端当前的设计草稿同步给内置工具（Agent 改样式时以此为准）。
func (c *ChatAPI) BindDesign(sessionID string, resumeID int64, resumeName, templateID, templateTitle string, style store.TemplateStyle, dirty bool) error {
	if c.tools == nil {
		return errors.New("内置工具未启用")
	}
	return c.tools.BindDesign(sessionID, resumeID, resumeName, templateID, templateTitle, style, dirty)
}

// ConfirmDesignSave 用户在前端点击「确认保存」后凭一次性令牌执行待确认的落库
// （设计保存或存为模板）。令牌只能由应用事件发给前端，模型拿不到，注入无法绕过。
func (c *ChatAPI) ConfirmDesignSave(token string) error {
	if c.tools == nil {
		return errors.New("内置工具未启用")
	}
	return c.tools.ConfirmPending(token)
}

// CancelDesignSave 取消一次待确认落库。
func (c *ChatAPI) CancelDesignSave(token string) error {
	if c.tools == nil {
		return nil
	}
	return c.tools.CancelPending(token)
}

// UnbindDesign 在离开模板设计页时解除绑定。
func (c *ChatAPI) UnbindDesign(sessionID string) error {
	if c.tools == nil {
		return nil
	}
	return c.tools.UnbindDesign(sessionID)
}

func (c *ChatAPI) OpenDir(path string) error { return c.service.OpenDir(path) }

func (c *ChatAPI) RestartAgent() error { return c.service.Restart() }

func (d *DataService) GenerateGreeting(job store.Job) (greet.Result, error) {
	return d.GenerateGreetingWithOptions(job, greet.Options{})
}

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

func (d *DataService) FetchModels(kind, baseURL, apiKey string) ([]string, error) {
	return llm.FetchModels(context.Background(), kind, baseURL, apiKey)
}

func (d *DataService) Connection() map[string]string {
	return map[string]string{
		"baseUrl": "http://127.0.0.1:" + strconv.Itoa(d.cfg.Port),
		"dbPath":  d.cfg.DBPath,
	}
}

// requestShowExistingInstance 第二实例启动时通知已运行实例显示并聚焦主窗口。
// 走本机 API 的 POST /show（需要连接令牌，令牌文件同用户可读）；失败就只是退出，不影响首实例。
func requestShowExistingInstance(cfg *config.Config) {
	token, err := config.LoadOrCreateAPIToken(cfg.Dir)
	if err != nil {
		return
	}
	client := &http.Client{Timeout: 2 * time.Second}
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost,
		"http://127.0.0.1:"+strconv.Itoa(cfg.Port)+"/show", nil)
	if err != nil {
		return
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err == nil {
		resp.Body.Close()
	}
}

func main() {
	// MCP 子进程模式：pi 按 mcp.json 用 `本二进制 --agent-mcp` 拉起我们，
	// 这里只能跑 stdio JSON-RPC，不能碰数据库/端口/窗口，所以放在最前面。
	if slices.Contains(os.Args[1:], "--agent-mcp") {
		os.Exit(agentmcp.Serve(agentmcp.Options{
			APIBase: os.Getenv(agentmcp.EnvAPI),
			Token:   os.Getenv(agentmcp.EnvToken),
			Version: version,
		}))
	}

	// 更新助手模式必须最先处理，其它活都不能先跑。
	//
	// Wails 的 updater 会以 WAILS_UPDATER_HELPER=1 重启本二进制，让它在父进程
	// 退出后把下载好的新版本换到位（application.New 内部也会调一次，但那太晚）：
	// 若在这里先跑 config.Load / store.Open+迁移 / 监听 4321 / 复制 121MB runtime，
	// 更新瞬间就会多出一个也开库、也迁移、也抢端口的"第二个 JobDesk"。
	// HandleHelperMode 在非助手模式下是空操作，正常启动不受影响。
	if os.Getenv("WAILS_UPDATER_HELPER") == "1" {
		updater.HandleHelperMode() // 完成替换/回滚/重启后会 os.Exit，不返回
	}

	cfg, err := config.Load(7382)
	if err != nil {
		log.Fatalf("加载配置失败: %v", err)
	}
	setupLog(cfg.Dir)

	// 先绑端口再做健康计数与开库：端口占用说明已有实例在跑——第二实例若先过 Guard，
	// 会在首实例还没跑满 healthyAfter 时把失败计数推过阈值、误触发回滚换掉运行中的程序。
	// 绑不上就直接退出（也是单实例约束），并尽力唤醒首实例窗口，别让用户对着没反应的图标反复点。
	apiListener, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.Port)))
	if err != nil {
		log.Printf("本机 API 端口 %d 无法监听（可能已有一个 JobDesk 在运行）: %v", cfg.Port, err)
		requestShowExistingInstance(cfg)
		return
	}
	defer apiListener.Close()

	// 启动健康门禁紧跟着端口：更新后的新版本如果连启动都活不下来（最典型是
	// schema 迁移把自己搞崩），就要在打开数据库之前安排回滚——再晚就会崩在
	// 同一个地方，连提示都出不去。
	if updatehealth.Guard(version) {
		log.Printf("版本 %s 在本机连续启动失败，已安排回滚到上一版，本次退出", version)
		return
	}
	// 跑过 healthyAfter 才算这台机器能跑这个版本；没跑到就会在下一次启动计数。
	updatehealth.MarkHealthySoon(version)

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
	var windowRef atomic.Pointer[application.WebviewWindow]

	// 内置工具桥：pi 扩展 → 本机 API → 设计工作区 / 前端事件。
	// API 服务与聊天服务都要用它，所以放在两者之前创建。
	agentTools := agenttools.NewBridge(st)
	agentTools.SetAPIBase("http://127.0.0.1:" + strconv.Itoa(cfg.Port))

	apiToken, err := config.LoadOrCreateAPIToken(cfg.Dir)
	if err != nil {
		log.Fatalf("准备 API 连接令牌失败: %v", err)
	}

	srv := &http.Server{
		Addr: net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.Port)),
		Handler: api.New(st, providers, greetFunc(st, providers),
			api.WithAPIToken(apiToken),
			api.WithGreetWithOptions(greetWithOptionsFunc(st, providers)),
			api.WithReply(replyFunc(st, providers)),
			api.WithAgentTools(agentTools),
			api.WithOnThemeChange(func(theme string) {
				if a := appRef.Load(); a != nil {
					a.Event.Emit(eventSettingsTheme, theme)
				}
			}),
			api.WithOnShowWindow(func() {
				if w := windowRef.Load(); w != nil {
					w.Show()
					w.Focus()
				}
			}),
			api.WithOnFilterRulesChange(func(rules appcfg.FilterRules) {
				if a := appRef.Load(); a != nil {
					a.Event.Emit(eventSettingsFilterRules, rules)
				}
			}),
		),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	go func() {
		if err := srv.Serve(apiListener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("API 服务退出: %v", err)
		}
	}()

	bundled := bundledRuntimeDir()
	// 先把打包运行时复制到 app data，再解析实际运行时目录，保证首次启动即用独立副本
	if err := ensureRuntime(cfg.Dir, bundled); err != nil {
		log.Printf("警告：准备运行时失败: %v", err)
	}
	runtime := runtimeDir(cfg.Dir, bundled)
	if !hasRuntime(runtime) {
		log.Printf("警告：找不到运行时（%s），聊天功能不可用", runtime)
	} else {
		log.Printf("运行时: %s", runtime)
	}

	chatService := chat.New(providers, runtime, nil)
	chatService.SetStore(st)
	chatService.SetAgentTools(agentTools)

	// 更新清单地址（JOBDESK_UPDATE_URL 可覆盖，用来指向测试服务器）：
	// 应用更新与运行时更新必须用同一个地址，否则两边会拿到不同版本的清单。
	manifestURL := envOr("JOBDESK_UPDATE_URL", updateManifest)
	updateService, err := update.New(version, manifestURL, updatePublicKey,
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
				onProviderChange: func() { _ = chatService.RestartIdle() }, // 配置变更只重启空闲会话，不切断在途生成
				apiToken:         apiToken,
			}),
			application.NewService(&ChatAPI{service: chatService, tools: agentTools, appRef: &appRef}),
			application.NewService(&UpdateAPI{service: updateService, providers: providers, version: version, store: st, cfg: cfg}),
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
	agentTools.SetEmitter(func(event string, payload any) {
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
			// 调试路径也走统一安装收口（公钥门禁 + 换包前备份），不绕过保命备份
			if err := installWithBackup(loopCtx, updateService, st, cfg, version); err != nil {
				log.Printf("安装失败: %v", err)
				return
			}
			log.Printf("安装完成，重启应用")
			if err := updateService.Restart(loopCtx); err != nil {
				log.Printf("重启失败: %v", err)
			}
		}()
	}

	go runUpdateLoop(loopCtx, updateService, providers, chatService, app, st, cfg)
	go keepRuntimeCurrent(loopCtx, manifestURL, filepath.Join(cfg.Dir, "runtime"))

	window := newAppWindow(app, providers)
	windowRef.Store(window)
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
	// 关闭回收巡检并收尾所有 pi 子进程
	_ = chatService.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

// setupLog 在 Windows 图形构建里把日志落到 app.log。
//
// build-win.sh 用 -H windowsgui，进程没有控制台，stderr 无处可去：不落文件的话，
// “更新失败”“找不到运行时”这类诊断在用户机器上等于不存在，界面只剩一句概括。
// 文件先于 stderr 写，MultiWriter 遇错即停也不会让文件丢日志。
func setupLog(dir string) {
	if runtime.GOOS != "windows" {
		return
	}
	path := filepath.Join(dir, "app.log")
	if fi, err := os.Stat(path); err == nil && fi.Size() > 4<<20 {
		_ = os.Rename(path, path+".old")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	log.SetOutput(io.MultiWriter(f, os.Stderr))
	log.Printf("JobDesk %s 启动（%s/%s，日志 %s）", version, runtime.GOOS, runtime.GOARCH, path)
}

func bundledRuntimeDir() string {
	if dir := os.Getenv("JOBDESK_RUNTIME_DIR"); dir != "" {
		return dir
	}
	exe, err := os.Executable()
	if err != nil {
		return "runtime"
	}
	base := filepath.Dir(exe)
	candidates := []string{
		filepath.Join(base, "runtime"),
		filepath.Join(base, "..", "runtime"),
		filepath.Join(base, "..", "Resources", "runtime"),
	}
	// 开发构建的 .dev.app 不带 runtime，额外找仓库里的 app/runtime（见 runtime_dir_dev.go）
	if dev := devBundledRuntime(base); dev != "" {
		candidates = append(candidates, dev)
	}
	for _, candidate := range candidates {
		if hasRuntime(candidate) {
			return candidate
		}
	}
	return filepath.Join(base, "runtime")
}

// hasRuntime 报告 dir 里有没有 bun 可执行文件。
// 用 piagent.RuntimePaths 解析文件名：macOS/Linux 是 bun，Windows 是 bun.exe。
func hasRuntime(dir string) bool {
	bun, _ := piagent.RuntimePaths(dir)
	info, err := os.Stat(bun)
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

// runtimeDir 运行时优先用 app data 里的副本（更新只替换 .app，不动这里）
func runtimeDir(appData, bundled string) string {
	if devRuntimeInPlace && hasRuntime(bundled) {
		return bundled
	}
	installed := filepath.Join(appData, "runtime")
	if hasRuntime(installed) {
		return installed
	}
	return bundled
}

// runtimeMarker 记录副本来自哪个构建：应用版本 + 内置 bun 大小 + 内置 pi 版本。
// 只判断 .ready 是否存在时，新 .app 里升级过的 bun/pi 对已装过 full 包的用户
// 永远不生效（runtimeDir 总是优先返回 app data 里的旧副本）。
func runtimeMarker(bundled string) string {
	marker := version
	if bun, _ := piagent.RuntimePaths(bundled); true {
		if info, err := os.Stat(bun); err == nil {
			marker += fmt.Sprintf("|%d", info.Size())
		}
	}
	if raw, err := os.ReadFile(filepath.Join(bundled, "pi", "package.json")); err == nil {
		var pkg struct {
			Version string `json:"version"`
		}
		if json.Unmarshal(raw, &pkg) == nil && pkg.Version != "" {
			marker += "|" + pkg.Version
		}
	}
	return marker
}

func ensureRuntime(appData, bundled string) error {
	installed := filepath.Join(appData, "runtime")
	if !hasRuntime(bundled) {
		return nil // 薄包里没有运行时，等更新流程补齐
	}
	if devRuntimeInPlace {
		return nil // 开发构建就地跑仓库里的运行时，不复制
	}

	want := runtimeMarker(bundled)
	if raw, err := os.ReadFile(filepath.Join(installed, ".ready")); err == nil {
		if strings.TrimSpace(string(raw)) == want {
			return nil
		}
	}

	// 先写到临时目录再原子替换：旧逻辑先 RemoveAll 再拷贝，两个实例同时启动时
	// 一个会把另一个正在拷贝（甚至正在使用）的 runtime 毁掉
	tmp := installed + ".tmp"
	if err := os.RemoveAll(tmp); err != nil {
		return err
	}
	if err := copyTree(bundled, tmp); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(tmp, ".ready"), []byte(want), 0o644); err != nil {
		return err
	}
	if err := os.RemoveAll(installed); err != nil {
		return err
	}
	return os.Rename(tmp, installed)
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

// 自动重启前等“空闲”的上限与轮询间隔。
//
// 用户在聊天里等一条流式回复时重启，等于把这条回复切断（pi 子进程也会被结束）。
// 所以有会话在跑就先等；等太久就放弃自动重启：更新包已经下载并校验好，
// 用户点“重启并安装”或下次启动时都可以完成。
const (
	updateIdleWait = 30 * time.Minute
	updateIdleTick = 30 * time.Second
)

func runUpdateLoop(ctx context.Context, service *update.Service, providers *appcfg.ProviderStore, chatSvc *chat.Service, app *application.App, st *store.Store, cfg *config.Config) {
	if service == nil {
		return
	}
	if strings.TrimSpace(updatePublicKey) == "" {
		// 这类构建只能本地调试：带签名的清单装不上，不带签名的清单又不验签。
		// 直接停掉整条自动更新链，不再走任何安装路径（手动路径在 UpdateAPI 里同样拒绝）。
		log.Printf("警告：本次构建未注入 UPDATE_PUBKEY，自动更新已停用（仅适合本地调试）")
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
			case !info.Available:
			case info.Blocked != "":
				// 这个版本在这台机器上装不上（签名/目录/系统策略）：
				// 不重复下载（每次 70MB 级），但仍告诉界面“有新版、为什么装不上”。
				log.Printf("新版本 %s 本机装不上，已跳过：%s", info.Latest, info.Blocked)
				app.Event.Emit(eventUpdateAvailable, info)
			default:
				log.Printf("发现新版本 %s（自动下载=%v）", info.Latest, settings.AutoDownload)
				app.Event.Emit(eventUpdateAvailable, info)
				if settings.AutoDownload {
					if !service.AutoDownloadOpen() {
						// 24 小时内已自动下载过一次：不为了追每个小版本反复吃流量，
						// 交给用户点击（界面已有“新版本可用”）。
						log.Printf("新版本 %s 已发现，但 24 小时内已自动下载过，等用户手动安装", info.Latest)
						break
					}
					// 换包之前先把数据库快照与旧版本副本备好（手动安装走的是同一个函数）
					if !prepareUpdate(st, cfg, version) {
						log.Printf("更新前备份失败，取消本次自动安装")
						break
					}
					if err := service.Install(ctx); err != nil {
						log.Printf("自动安装失败: %v", err)
						break
					}
					service.NoteDownloaded()
					log.Printf("更新已下载并校验，等空闲后重启")
					restartWhenIdle(ctx, service, chatSvc)
					return
				}
			}
		}
		// 每轮重新读设置，改频率下一轮生效
		if !sleepContext(ctx, time.Duration(settings.IntervalHours)*time.Hour) {
			return
		}
	}
}

// restartWhenIdle 在用户不忙时把已下载的更新换进去。
// 忙的定义是“有会话在跑”（chat.Service.Busy）：此时重启会切断正在流式输出的回复。
func restartWhenIdle(ctx context.Context, service *update.Service, chatSvc *chat.Service) {
	deadline := time.Now().Add(updateIdleWait)
	for {
		if chatSvc == nil || !chatSvc.Busy() {
			log.Printf("应用空闲，重启以完成更新")
			if err := service.Restart(ctx); err != nil {
				log.Printf("重启失败: %v", err)
				return
			}
			log.Printf("重启已交给更新助手（本进程即将退出）；若长时间没回来，见 app.log")
			return
		}
		if time.Now().After(deadline) {
			log.Printf("会话一直在跑，放弃自动重启：更新已下载，点“重启并安装”或下次启动生效")
			return
		}
		if !sleepContext(ctx, updateIdleTick) {
			return
		}
	}
}

// updatePublicKeyBytes 是编译期注入的 ed25519 公钥；没有或格式不对时返回 nil。
func updatePublicKeyBytes() ed25519.PublicKey {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(updatePublicKey))
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil
	}
	return ed25519.PublicKey(raw)
}

// keepRuntimeCurrent 在后台把内置运行时（bun + pi）升到清单声明的版本。
//
// 应用更新包不带 runtime：Windows 的更新包只能是单个 exe（Wails 只认唯一顶层
// 条目），macOS 的 thin 包也不含 runtime。所以 bun/pi 升级只能由应用自己拉一次。
// 失败只记日志：聊天继续用旧运行时，不影响启动。
// prepareUpdate 在换包之前做两件保命的事：
//   - 给数据库留一份一致性快照（VACUUM INTO）：迁移出问题时至少数据还在；
//   - 把当前版本复制到 <配置目录>/previous：新版本起不来时 updatehealth 用它回滚。
//
// 任一步失败都返回 false，调用方据此中止安装：没有快照/旧版副本时换包失败无处可退。
func prepareUpdate(st *store.Store, cfg *config.Config, version string) bool {
	if st != nil && cfg != nil {
		if path, err := st.BackupTo(filepath.Join(cfg.Dir, "backups"), "pre-"+version); err != nil {
			log.Printf("更新前备份数据库失败: %v", err)
			return false
		} else {
			log.Printf("已备份数据库: %s", path)
		}
	}
	exe, err := os.Executable()
	if err != nil {
		log.Printf("保留上一版失败（这次更新将无法自动回滚）: %v", err)
		return false
	}
	path, err := updatehealth.KeepPrevious(version, updatehealth.Target(exe))
	if err != nil {
		log.Printf("保留上一版失败（这次更新将无法自动回滚）: %v", err)
		return false
	}
	log.Printf("已保留上一版: %s", path)
	return true
}

func keepRuntimeCurrent(ctx context.Context, manifestURL, dir string) {
	key := updatePublicKeyBytes()
	if len(key) == 0 {
		return // 没有公钥的构建不装任何东西（与 UpdateAPI.Install 同一口径）
	}
	// 别和首屏抢带宽
	if !sleepContext(ctx, 30*time.Second) {
		return
	}
	old := update.RuntimeVersionIn(dir)
	version, err := update.EnsureRuntime(ctx, manifestURL, key, dir)
	if err != nil {
		log.Printf("更新运行时失败（继续用 %q）: %v", old, err)
		return
	}
	if version == "" || version == old {
		return
	}
	// 已有的 pi 子进程继续跑旧的 bun，新会话用新的
	log.Printf("运行时已更新到 %s（新会话生效）", version)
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
