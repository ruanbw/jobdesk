package api

import (
	"context"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"

	"jobdesk/internal/appcfg"
	"jobdesk/internal/greet"
	"jobdesk/internal/store"
)

func init() {
	gin.SetMode(gin.ReleaseMode)
}

type Server struct {
	store               *store.Store
	providers           *appcfg.ProviderStore
	greet               func(context.Context, store.Job) (greet.Result, error)
	greetWithOpts       func(context.Context, store.Job, greet.Options) (greet.Result, error)
	reply               func(context.Context, greet.ReplyRequest) (greet.ReplyResult, error)
	onThemeChange       func(string)
	onFilterRulesChange func(appcfg.FilterRules)
}

// Option 是本机 API 的可选回调。
type Option func(*Server)

// WithOnThemeChange 在扩展修改主题时通知宿主（如推送到 Wails 窗口）。
func WithOnThemeChange(fn func(string)) Option {
	return func(s *Server) { s.onThemeChange = fn }
}

// WithGreetWithOptions 注入带偏好选项的打招呼语生成函数；若设置则优先于 generate 使用。
func WithGreetWithOptions(fn func(context.Context, store.Job, greet.Options) (greet.Result, error)) Option {
	return func(s *Server) { s.greetWithOpts = fn }
}

// WithOnFilterRulesChange 在扩展修改列表页排雷规则时通知宿主（如推送到 Wails 窗口）。
func WithOnFilterRulesChange(fn func(appcfg.FilterRules)) Option {
	return func(s *Server) { s.onFilterRulesChange = fn }
}

// WithReply 注入多轮聊天回复生成函数；未设置时 /api/reply 返回 503。
func WithReply(fn func(context.Context, greet.ReplyRequest) (greet.ReplyResult, error)) Option {
	return func(s *Server) { s.reply = fn }
}

// New 组装本机 API（基于 Gin + gin-contrib/cors）；greet 为 nil 时打招呼生成接口返回 503。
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
	}

	return r
}

func (s *Server) health(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"ok": true, "service": "boss-app"})
}

func (s *Server) postJob(c *gin.Context) {
	var job store.Job
	if err := c.ShouldBindJSON(&job); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json: " + err.Error()})
		return
	}
	if err := s.store.UpsertJob(job); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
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
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"jobs": jobs})
}

func (s *Server) postVisit(c *gin.Context) {
	var body struct {
		JobID     string `json:"jobId" binding:"required"`
		VisitedAt int64  `json:"visitedAt"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json: " + err.Error()})
		return
	}
	if err := s.store.AddVisit(body.JobID, body.VisitedAt); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// postJobStage 更新岗位的求职进度阶段（收藏 / 已打招呼 / 已投递 / 面试 / Offer 等）。
func (s *Server) postJobStage(c *gin.Context) {
	var body struct {
		JobID string `json:"jobId" binding:"required"`
		Stage string `json:"stage"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json: " + err.Error()})
		return
	}
	if err := s.store.UpdateJobStage(body.JobID, body.Stage, 0); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "stage": body.Stage})
}

// postJobNote 保存岗位备注（HR 反馈、面试题、薪资范围等）。
func (s *Server) postJobNote(c *gin.Context) {
	var body struct {
		JobID string `json:"jobId" binding:"required"`
		Note  string `json:"note"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json: " + err.Error()})
		return
	}
	if err := s.store.UpdateJobNote(body.JobID, body.Note); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (s *Server) postResume(c *gin.Context) {
	var resume store.Resume
	if err := c.ShouldBindJSON(&resume); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json: " + err.Error()})
		return
	}
	if err := s.store.SaveResume(resume); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// listProviders 只暴露平台摘要（不含密钥），扩展据此决定生成按钮是否可用
func (s *Server) listProviders(c *gin.Context) {
	list, err := s.providers.ListProviders()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	ready := false
	providers := make([]gin.H, 0, len(list))
	for _, provider := range list {
		// 只要配了平台并选了默认模型就算可用；模型类型不合适由生成时报错提示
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

// postGreeting 依据岗位 + 已存简历生成一条或多条打招呼语（支持可选 options 覆盖默认偏好）
func (s *Server) postGreeting(c *gin.Context) {
	if s.greet == nil && s.greetWithOpts == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "生成功能未启用"})
		return
	}

	var req struct {
		store.Job
		Options *greet.Options `json:"options"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json: " + err.Error()})
		return
	}
	if req.Title == "" && req.Description == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "缺少岗位信息"})
		return
	}

	var opts greet.Options
	if req.Options != nil {
		opts = *req.Options
	}

	var (
		result greet.Result
		err    error
	)
	if s.greetWithOpts != nil {
		result, err = s.greetWithOpts(c.Request.Context(), req.Job, opts)
	} else {
		result, err = s.greet(c.Request.Context(), req.Job)
	}
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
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

// postReply 依据岗位 + 简历 + 多轮聊天记录生成 2~3 条候选回复与沟通策略
func (s *Server) postReply(c *gin.Context) {
	if s.reply == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "多轮回复功能未启用"})
		return
	}

	var req greet.ReplyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json: " + err.Error()})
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
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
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
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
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
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid json: " + err.Error()})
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

	settings := s.providers.LoadSettings()
	if body.Theme != nil {
		settings.Theme = *body.Theme
	}
	if body.GreetPrefs != nil {
		settings.GreetPrefs = appcfg.NormalizeGreetPrefs(*body.GreetPrefs)
	}
	if body.FilterRules != nil {
		settings.FilterRules = *body.FilterRules
	}
	if err := s.providers.SaveSettings(settings); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	saved := s.providers.LoadSettings()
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

func isExtensionOrigin(origin string) bool {
	return strings.HasPrefix(origin, "chrome-extension://") || strings.HasPrefix(origin, "moz-extension://")
}

// guard：本机接口不需要 token，但拒绝一切非浏览器扩展的 Origin（含同主机网页、null、file://），并要求 JSON 请求体
func (s *Server) guard() gin.HandlerFunc {
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" && !isExtensionOrigin(origin) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "origin not allowed"})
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
