package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"

	"jobdesk/internal/agenttools"
	"jobdesk/internal/appcfg"
	"jobdesk/internal/greet"
	"jobdesk/internal/store"
)

func init() {
	gin.SetMode(gin.ReleaseMode)
}

type Server struct {
	store      *store.Store
	providers  *appcfg.ProviderStore
	agentTools *agenttools.Bridge
	// apiToken 非空时 /api/* 与 /healthz（agent/tool 除外）要求 Bearer 令牌。
	// 默认 fail-closed：令牌为空一律拒绝（生产入口总是注入令牌）；只有测试显式 WithAllowNoToken 才放行无令牌路径。
	apiToken            string
	allowNoToken        bool
	greet               func(context.Context, store.Job) (greet.Result, error)
	greetWithOpts       func(context.Context, store.Job, greet.Options) (greet.Result, error)
	reply               func(context.Context, greet.ReplyRequest) (greet.ReplyResult, error)
	onThemeChange       func(string)
	onFilterRulesChange func(appcfg.FilterRules)
	// onShowWindow 由第二实例通过 POST /show（需连接令牌）触发：聚焦已运行实例的主窗口
	onShowWindow func()
}

type Option func(*Server)

func WithOnThemeChange(fn func(string)) Option {
	return func(s *Server) { s.onThemeChange = fn }
}

// WithGreetWithOptions 注入带偏好选项的打招呼语生成函数；若设置则优先于 generate 使用。
func WithGreetWithOptions(fn func(context.Context, store.Job, greet.Options) (greet.Result, error)) Option {
	return func(s *Server) { s.greetWithOpts = fn }
}

func WithOnFilterRulesChange(fn func(appcfg.FilterRules)) Option {
	return func(s *Server) { s.onFilterRulesChange = fn }
}

func WithReply(fn func(context.Context, greet.ReplyRequest) (greet.ReplyResult, error)) Option {
	return func(s *Server) { s.reply = fn }
}

// WithAPIToken 配置本机 API 连接令牌：扩展必须在 Authorization 头携带它。
func WithAPIToken(token string) Option {
	return func(s *Server) { s.apiToken = strings.TrimSpace(token) }
}

// WithAllowNoToken 显式允许「未配置连接令牌时仍可访问」——仅供单测，生产入口禁止使用。
func WithAllowNoToken() Option {
	return func(s *Server) { s.allowNoToken = true }
}

// WithOnShowWindow 注入「显示主窗口」回调（第二实例唤醒用）。
func WithOnShowWindow(fn func()) Option {
	return func(s *Server) { s.onShowWindow = fn }
}

// WithAgentTools 打开 /api/agent/tool：pi 扩展用 token 回调本机，执行内置工具。
func WithAgentTools(bridge *agenttools.Bridge) Option {
	return func(s *Server) { s.agentTools = bridge }
}

func New(st *store.Store, providers *appcfg.ProviderStore, generate func(context.Context, store.Job) (greet.Result, error), opts ...Option) http.Handler {
	s := &Server{store: st, providers: providers, greet: generate}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}

	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(cors.New(cors.Config{
		AllowOriginFunc:           isExtensionOrigin,
		AllowMethods:              []string{http.MethodGet, http.MethodPost, http.MethodOptions},
		AllowHeaders:              []string{"Authorization", "Content-Type"},
		MaxAge:                    600 * time.Second,
		OptionsResponseStatusCode: http.StatusNoContent,
	}))
	r.Use(s.guard())

	r.GET("/healthz", s.health)
	r.POST("/show", func(c *gin.Context) {
		if s.onShowWindow != nil {
			s.onShowWindow()
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	apiGroup := r.Group("/api")
	{
		apiGroup.POST("/jobs", limitBody(1<<20), s.postJob)
		apiGroup.GET("/jobs", s.listJobs)
		apiGroup.POST("/visits", limitBody(1<<16), s.postVisit)
		apiGroup.POST("/jobs/stage", limitBody(1<<14), s.postJobStage)
		apiGroup.POST("/jobs/note", limitBody(1<<16), s.postJobNote)
		apiGroup.POST("/resume", limitBody(2<<20), s.postResume)
		apiGroup.GET("/resume", s.getResume)
		apiGroup.POST("/greeting", limitBody(1<<20), s.postGreeting)
		apiGroup.POST("/reply", limitBody(1<<20), s.postReply)
		apiGroup.GET("/providers", s.listProviders)
		apiGroup.GET("/settings", s.getSettings)
		apiGroup.POST("/settings", limitBody(1<<16), s.postSettings)
		apiGroup.POST("/agent/tool", limitBody(1<<20), s.postAgentTool)
	}

	r.NoRoute(func(c *gin.Context) {
		c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
	})
	r.NoMethod(func(c *gin.Context) {
		c.JSON(http.StatusMethodNotAllowed, gin.H{"error": "method not allowed"})
	})

	return r
}

// bindJSON 严格绑定：DisallowUnknownFields 拒绝未知字段（拼写错误不再静默丢弃），
// 解码后多读一次拒绝尾随的第二个 JSON/垃圾数据（此前只读第一个值），
// 再跑 gin 的 binding tag 校验（required 等）。超限回 413，其余 400 不透传内部错误细节。
func bindJSON(c *gin.Context, target any) bool {
	reject := func(err error) bool {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "请求体过大"})
			return false
		}
		log.Printf("绑定请求体失败: %v", err)
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json"})
		return false
	}
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return reject(err)
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		if err == nil {
			return reject(errors.New("请求体包含多个 JSON 值"))
		}
		return reject(err)
	}
	if binding.Validator != nil {
		if err := binding.Validator.ValidateStruct(target); err != nil {
			return reject(err)
		}
	}
	return true
}

// storeErr 统一存储错误响应：岗位不存在回 404，其余只记日志回通用 500 文案。
func storeErr(c *gin.Context, err error) {
	if errors.Is(err, store.ErrInvalidResume) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "简历内容无效"})
		return
	}
	if errors.Is(err, store.ErrJobNotFound) {
		c.JSON(http.StatusNotFound, gin.H{"error": "岗位不存在"})
		return
	}
	log.Printf("存储操作失败: %v", err)
	c.JSON(http.StatusInternalServerError, gin.H{"error": "服务器内部错误"})
}

func (s *Server) health(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"ok": true, "service": "jobdesk-app"})
}

// jobPostInput 是扩展上报岗位的窄 DTO：只收抓取字段。
// 整体绑定 store.Job 会让上报方能伪造 stage/pinned/匹配评估等服务端托管字段。
type jobPostInput struct {
	ID          string   `json:"id"`
	Source      string   `json:"source"`
	Title       string   `json:"title"`
	Salary      string   `json:"salary"`
	Company     string   `json:"company"`
	Meta        []string `json:"meta"`
	Tags        []string `json:"tags"`
	Description string   `json:"description"`
	URL         string   `json:"url"`
}

func (in jobPostInput) toJob() store.Job {
	return store.Job{
		ID: in.ID, Source: in.Source, Title: in.Title, Salary: in.Salary,
		Company: in.Company, Meta: in.Meta, Tags: in.Tags,
		Description: in.Description, URL: in.URL,
	}
}

func (s *Server) postJob(c *gin.Context) {
	var input jobPostInput
	if !bindJSON(c, &input) {
		return
	}
	job := input.toJob()
	if strings.TrimSpace(job.ID) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "缺少岗位 ID"})
		return
	}
	if err := s.store.UpsertJob(job); err != nil {
		storeErr(c, err)
		return
	}
	if err := s.store.Prune(time.Now()); err != nil {
		// 岗位已写入，清理失败只记录日志，不把请求判成 500 导致扩展重复上报
		log.Printf("清理旧数据失败: %v", err)
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "id": job.ID})
}

func (s *Server) listJobs(c *gin.Context) {
	limit, _ := strconv.Atoi(c.Query("limit"))
	jobs, err := s.store.ListJobs(limit)
	if err != nil {
		storeErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"jobs": jobs})
}

func (s *Server) postVisit(c *gin.Context) {
	var body struct {
		JobID      string `json:"jobId" binding:"required"`
		VisitedAt  int64  `json:"visitedAt"`
		ClientOpID string `json:"clientOpId"`
	}
	if !bindJSON(c, &body) {
		return
	}
	if err := s.store.AddVisit(body.JobID, body.VisitedAt, strings.TrimSpace(body.ClientOpID)); err != nil {
		storeErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (s *Server) postJobStage(c *gin.Context) {
	var body struct {
		JobID string `json:"jobId" binding:"required"`
		Stage string `json:"stage"`
	}
	if !bindJSON(c, &body) {
		return
	}
	if !store.ValidStage(strings.TrimSpace(body.Stage)) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效的求职阶段"})
		return
	}
	if err := s.store.UpdateJobStage(body.JobID, body.Stage, 0); err != nil {
		storeErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "stage": body.Stage})
}

func (s *Server) postJobNote(c *gin.Context) {
	var body struct {
		JobID string `json:"jobId" binding:"required"`
		Note  string `json:"note"`
	}
	if !bindJSON(c, &body) {
		return
	}
	if err := s.store.UpdateJobNote(body.JobID, body.Note); err != nil {
		storeErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// resumePostInput 是扩展上报简历的窄 DTO：只收抓取字段，
// doc/style/templateId/source 等服务端托管字段不接受上报（防伪造样式快照绕过设计流程）。
// 字段级上限与总 body 上限（2MB）叠加，避免细粒度条目落盘后反复解析。
type resumePostInput struct {
	Name     string `json:"name"`
	Phone    string `json:"phone"`
	Email    string `json:"email"`
	Sections []struct {
		Key   string `json:"key"`
		Label string `json:"label"`
		Text  string `json:"text"`
	} `json:"sections"`
	Text     string `json:"text"`
	URL      string `json:"url"`
	SyncedAt int64  `json:"syncedAt"`
}

const (
	maxResumeNameRunes    = 128
	maxResumeContactRunes = 254
	maxResumeURLRunes     = 2048
	maxResumeTextRunes    = 1 << 20
	maxResumeSectionRunes = 64 << 10
)

func runeLen(text string) int { return len([]rune(text)) }

func (s *Server) postResume(c *gin.Context) {
	var input resumePostInput
	if !bindJSON(c, &input) {
		return
	}
	if runeLen(input.Name) > maxResumeNameRunes || runeLen(input.Phone) > maxResumeContactRunes ||
		runeLen(input.Email) > maxResumeContactRunes || runeLen(input.URL) > maxResumeURLRunes ||
		runeLen(input.Text) > maxResumeTextRunes || len(input.Sections) > 64 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "简历字段过长"})
		return
	}
	resume := store.Resume{
		Name: input.Name, Phone: input.Phone, Email: input.Email,
		Text: input.Text, URL: input.URL, SyncedAt: input.SyncedAt,
	}
	for _, section := range input.Sections {
		if runeLen(section.Key) > 64 || runeLen(section.Label) > 64 || runeLen(section.Text) > maxResumeSectionRunes {
			c.JSON(http.StatusBadRequest, gin.H{"error": "简历分区字段过长"})
			return
		}
		resume.Sections = append(resume.Sections, store.Section{Key: section.Key, Label: section.Label, Text: section.Text})
	}
	if err := s.store.SaveResume(resume); err != nil {
		storeErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// listProviders 只暴露平台摘要（不含密钥），扩展据此决定生成按钮是否可用
func (s *Server) listProviders(c *gin.Context) {
	list, err := s.providers.ListProviders()
	if err != nil {
		storeErr(c, err)
		return
	}

	ready := false
	providers := make([]gin.H, 0, len(list))
	for _, provider := range list {
		if provider.DefaultModel != "" {
			ready = true
		}
		providers = append(providers, gin.H{
			"id":           provider.ID,
			"name":         provider.Name,
			"kind":         provider.Kind,
			"baseUrl":      provider.BaseURL,
			"defaultModel": provider.DefaultModel,
		})
	}
	c.JSON(http.StatusOK, gin.H{"ready": ready, "providers": providers})
}

func (s *Server) postGreeting(c *gin.Context) {
	if s.greet == nil && s.greetWithOpts == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "生成功能未启用"})
		return
	}

	var req struct {
		jobPostInput
		Options *greet.Options `json:"options"`
	}
	if !bindJSON(c, &req) {
		return
	}
	if req.Title == "" && req.Description == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "缺少岗位信息"})
		return
	}
	job := req.jobPostInput.toJob()

	var opts greet.Options
	if req.Options != nil {
		opts = *req.Options
	}

	var (
		result greet.Result
		err    error
	)
	if s.greetWithOpts != nil {
		result, err = s.greetWithOpts(c.Request.Context(), job, opts)
	} else {
		result, err = s.greet(c.Request.Context(), job)
	}
	if err != nil {
		// 上游错误细节（含第三方网关 URL/文本）只记日志，客户端看通用文案
		log.Printf("生成打招呼语失败: %v", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "生成失败，请稍后重试"})
		return
	}

	variants := result.Variants
	if variants == nil {
		if result.Text != "" {
			variants = []string{result.Text}
		} else {
			variants = []string{}
		}
	}
	c.JSON(http.StatusOK, gin.H{
		"text":        result.Text,
		"variants":    variants,
		"assessment":  result.Assessment,
		"violations":  result.Violations,
		"regenerated": result.Regenerated,
	})
}

func (s *Server) postReply(c *gin.Context) {
	if s.reply == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "多轮回复功能未启用"})
		return
	}

	var req greet.ReplyRequest
	if !bindJSON(c, &req) {
		return
	}

	hasMessage := false
	for _, msg := range req.Messages {
		if strings.TrimSpace(msg.Text) != "" {
			hasMessage = true
			break
		}
	}
	if !hasMessage {
		c.JSON(http.StatusBadRequest, gin.H{"error": "缺少聊天记录"})
		return
	}

	result, err := s.reply(c.Request.Context(), req)
	if err != nil {
		log.Printf("生成回复失败: %v", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "生成失败，请稍后重试"})
		return
	}
	replies := result.Replies
	if replies == nil {
		replies = []string{}
	}
	c.JSON(http.StatusOK, gin.H{
		"replies":  replies,
		"strategy": result.Strategy,
	})
}

func (s *Server) getResume(c *gin.Context) {
	resume, err := s.store.LatestResume()
	if err != nil {
		storeErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"resume": resume})
}

func (s *Server) getSettings(c *gin.Context) {
	settings := s.providers.LoadSettings()
	theme := settings.Theme
	if theme != "light" && theme != "dark" && theme != "auto" {
		theme = "auto"
	}
	c.JSON(http.StatusOK, gin.H{
		"theme":       theme,
		"greetPrefs":  settings.GreetPrefs,
		"filterRules": settings.FilterRules,
	})
}

func (s *Server) postSettings(c *gin.Context) {
	var body struct {
		Theme       *string             `json:"theme"`
		GreetPrefs  *appcfg.GreetPrefs  `json:"greetPrefs"`
		FilterRules *appcfg.FilterRules `json:"filterRules"`
	}
	if !bindJSON(c, &body) {
		return
	}
	if body.Theme == nil && body.GreetPrefs == nil && body.FilterRules == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing settings fields"})
		return
	}
	if body.Theme != nil {
		switch *body.Theme {
		case "auto", "light", "dark":
		default:
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid theme"})
			return
		}
	}

	// 读-改-写在同一把锁内（UpdateSettings），避免并发改不同字段时互相覆盖
	saved, err := s.providers.UpdateSettings(func(settings *appcfg.Settings) {
		if body.Theme != nil {
			settings.Theme = *body.Theme
		}
		if body.GreetPrefs != nil {
			settings.GreetPrefs = appcfg.NormalizeGreetPrefs(*body.GreetPrefs)
		}
		if body.FilterRules != nil {
			settings.FilterRules = appcfg.NormalizeFilterRules(*body.FilterRules)
		}
	})
	if err != nil {
		storeErr(c, err)
		return
	}
	if body.Theme != nil && s.onThemeChange != nil {
		s.onThemeChange(saved.Theme)
	}
	if body.FilterRules != nil && s.onFilterRulesChange != nil {
		s.onFilterRulesChange(saved.FilterRules)
	}
	c.JSON(http.StatusOK, gin.H{
		"ok":          true,
		"theme":       saved.Theme,
		"greetPrefs":  saved.GreetPrefs,
		"filterRules": saved.FilterRules,
	})
}

// postAgentTool 是 pi 扩展回调的唯一入口。它不走扩展 Origin 校验（请求来自
// pi 子进程而不是浏览器），改用应用启动时随机生成的 Bearer token 鉴权。
func (s *Server) postAgentTool(c *gin.Context) {
	if s.agentTools == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "内置工具未启用"})
		return
	}
	if !s.agentTools.Authorized(c.GetHeader("Authorization")) {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "工具通道鉴权失败"})
		return
	}

	var body struct {
		Tool       string          `json:"tool"`
		Args       json.RawMessage `json:"args"`
		SessionDir string          `json:"sessionDir"`
	}
	if !bindJSON(c, &body) {
		return
	}
	if strings.TrimSpace(body.Tool) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "缺少工具名"})
		return
	}

	result, err := s.agentTools.CallFromSession(body.Tool, body.Args, body.SessionDir)
	if err != nil {
		// 桥接层错误的原文面向模型（它需要据此自我纠正），但长度截断防内部细节（路径/参数回显）整段透传
		log.Printf("Agent 工具 %s 失败: %v", body.Tool, err)
		message := err.Error()
		if runes := []rune(message); len(runes) > 500 {
			message = string(runes[:500]) + "…"
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": message})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "result": result})
}

func validBearer(header, token string) bool {
	if token == "" || !strings.HasPrefix(header, "Bearer ") {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))), []byte(token)) == 1
}

func isExtensionOrigin(origin string) bool {
	return strings.HasPrefix(origin, "chrome-extension://") || strings.HasPrefix(origin, "moz-extension://")
}

// isLoopbackHost 判断 Host 头是否指向本机（允许带端口与 IPv6 字面量）。
func isLoopbackHost(host string) bool {
	if host == "" {
		return false
	}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// guard：本机接口不需要 token，但只接受浏览器扩展的 Origin，且 Host 必须指向本机。
//
// 只校验 Origin 不够：攻击者把自己域名 rebind 到 127.0.0.1 后，浏览器视其为同源请求、
// 根本不发 Origin，于是 GET /api/resume 能直接读走姓名/手机/邮箱。要求 Host 是回环地址
// 就能拦住这类请求（此时 Host 头是攻击者域名）。
func (s *Server) guard() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !isLoopbackHost(c.Request.Host) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "host not allowed"})
			return
		}
		path := c.Request.URL.Path
		switch {
		case path == "/api/agent/tool":
			// pi 子进程回调：不用浏览器 Origin、不用连接令牌，由 handler 校 bridge token
		case s.apiToken != "":
			if !validBearer(c.GetHeader("Authorization"), s.apiToken) {
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "unauthorized: 连接令牌不匹配"})
				return
			}
		case s.allowNoToken:
			origin := c.GetHeader("Origin")
			if origin != "" && !isExtensionOrigin(origin) {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "origin not allowed"})
				return
			}
		default:
			// 未配置令牌且未显式放行：拒绝全部（此前退化为仅 Origin 校验，空 Origin 的任意本机进程可读简历、改设置、耗模型额度）
			log.Printf("拒绝未鉴权请求（服务端未配置 API 令牌）: %s %s", c.Request.Method, path)
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "unauthorized: 服务端未配置连接令牌"})
			return
		}
		if c.Request.Method == http.MethodPost && !strings.Contains(c.GetHeader("Content-Type"), "application/json") {
			c.AbortWithStatusJSON(http.StatusUnsupportedMediaType, gin.H{"error": "content-type must be application/json"})
			return
		}
		c.Next()
	}
}

func limitBody(maxBytes int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBytes)
		c.Next()
	}
}
