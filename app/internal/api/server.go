package api

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"bossapp/internal/appcfg"
	"bossapp/internal/greet"
	"bossapp/internal/store"
)

type Server struct {
	store         *store.Store
	providers     *appcfg.ProviderStore
	greet         func(context.Context, store.Job) (greet.Result, error)
	onThemeChange func(string)
}

// Option 是本机 API 的可选回调。
type Option func(*Server)

// WithOnThemeChange 在扩展修改主题时通知宿主（如推送到 Wails 窗口）。
func WithOnThemeChange(fn func(string)) Option {
	return func(s *Server) { s.onThemeChange = fn }
}

// New 组装本机 API；greet 为 nil 时打招呼生成接口返回 503。
func New(st *store.Store, providers *appcfg.ProviderStore, generate func(context.Context, store.Job) (greet.Result, error), opts ...Option) http.Handler {
	s := &Server{store: st, providers: providers, greet: generate}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("POST /api/jobs", s.postJob)
	mux.HandleFunc("GET /api/jobs", s.listJobs)
	mux.HandleFunc("POST /api/visits", s.postVisit)
	mux.HandleFunc("POST /api/resume", s.postResume)
	mux.HandleFunc("GET /api/resume", s.getResume)
	mux.HandleFunc("POST /api/greeting", s.postGreeting)
	mux.HandleFunc("GET /api/providers", s.listProviders)
	mux.HandleFunc("GET /api/settings", s.getSettings)
	mux.HandleFunc("POST /api/settings", s.postSettings)

	return s.applyCORS(s.guard(mux))
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "service": "boss-app"})
}

func (s *Server) postJob(w http.ResponseWriter, r *http.Request) {
	var job store.Job
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&job); err != nil {
		httpError(w, http.StatusBadRequest, "invalid json: "+err.Error())
		return
	}
	if err := s.store.UpsertJob(job); err != nil {
		httpError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.store.Prune(time.Now()); err != nil {
		// 岗位已写入，清理失败只记录日志，不把请求判成 500 导致扩展重复上报
		log.Printf("清理旧数据失败: %v", err)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": job.ID})
}

func (s *Server) listJobs(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	jobs, err := s.store.ListJobs(limit)
	if err != nil {
		httpError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": jobs})
}

func (s *Server) postVisit(w http.ResponseWriter, r *http.Request) {
	var body struct {
		JobID     string `json:"jobId"`
		VisitedAt int64  `json:"visitedAt"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&body); err != nil {
		httpError(w, http.StatusBadRequest, "invalid json: "+err.Error())
		return
	}
	if body.JobID == "" {
		httpError(w, http.StatusBadRequest, "jobId 不能为空")
		return
	}
	if err := s.store.AddVisit(body.JobID, body.VisitedAt); err != nil {
		httpError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) postResume(w http.ResponseWriter, r *http.Request) {
	var resume store.Resume
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&resume); err != nil {
		httpError(w, http.StatusBadRequest, "invalid json: "+err.Error())
		return
	}
	if err := s.store.SaveResume(resume); err != nil {
		httpError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// listProviders 只暴露平台摘要（不含密钥），扩展据此决定生成按钮是否可用
func (s *Server) listProviders(w http.ResponseWriter, r *http.Request) {
	list, err := s.providers.ListProviders()
	if err != nil {
		httpError(w, http.StatusInternalServerError, err.Error())
		return
	}

	ready := false
	providers := make([]map[string]any, 0, len(list))
	for _, provider := range list {
		// 只要配了平台并选了默认模型就算可用；模型类型不合适由生成时报错提示
		if provider.DefaultModel != "" {
			ready = true
		}
		providers = append(providers, map[string]any{
			"id":           provider.ID,
			"name":         provider.Name,
			"kind":         provider.Kind,
			"baseUrl":      provider.BaseURL,
			"defaultModel": provider.DefaultModel,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"ready": ready, "providers": providers})
}

// postGreeting 依据岗位 + 已存简历生成一条打招呼语
func (s *Server) postGreeting(w http.ResponseWriter, r *http.Request) {
	if s.greet == nil {
		httpError(w, http.StatusServiceUnavailable, "生成功能未启用")
		return
	}

	var job store.Job
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&job); err != nil {
		httpError(w, http.StatusBadRequest, "invalid json: "+err.Error())
		return
	}
	if job.Title == "" && job.Description == "" {
		httpError(w, http.StatusBadRequest, "缺少岗位信息")
		return
	}

	result, err := s.greet(r.Context(), job)
	if err != nil {
		httpError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"text":        result.Text,
		"assessment":  result.Assessment,
		"violations":  result.Violations,
		"regenerated": result.Regenerated,
	})
}

func (s *Server) getResume(w http.ResponseWriter, r *http.Request) {
	resume, err := s.store.LatestResume()
	if err != nil {
		httpError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"resume": resume})
}

func (s *Server) getSettings(w http.ResponseWriter, r *http.Request) {
	settings := s.providers.LoadSettings()
	theme := settings.Theme
	if theme != "light" && theme != "dark" && theme != "auto" {
		theme = "auto"
	}
	writeJSON(w, http.StatusOK, map[string]any{"theme": theme})
}

func (s *Server) postSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Theme string `json:"theme"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<14)).Decode(&body); err != nil {
		httpError(w, http.StatusBadRequest, "invalid json: "+err.Error())
		return
	}
	if body.Theme != "auto" && body.Theme != "light" && body.Theme != "dark" {
		httpError(w, http.StatusBadRequest, "invalid theme")
		return
	}
	settings := s.providers.LoadSettings()
	settings.Theme = body.Theme
	if err := s.providers.SaveSettings(settings); err != nil {
		httpError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if s.onThemeChange != nil {
		s.onThemeChange(settings.Theme)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "theme": settings.Theme})
}

func isExtensionOrigin(origin string) bool {
	return strings.HasPrefix(origin, "chrome-extension://") || strings.HasPrefix(origin, "moz-extension://")
}

// guard：本机接口不需要 token，但拒绝一切非浏览器扩展的 Origin（包含网页、null、file://），并要求 JSON 请求体
func (s *Server) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && !isExtensionOrigin(origin) {
			httpError(w, http.StatusForbidden, "origin not allowed")
			return
		}
		if r.Method == http.MethodPost && !strings.Contains(r.Header.Get("Content-Type"), "application/json") {
			httpError(w, http.StatusUnsupportedMediaType, "content-type must be application/json")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) applyCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 只回显扩展来源（Chrome / Firefox）；不带 Origin 的请求（curl / 本机客户端）不需要 CORS
		if origin := r.Header.Get("Origin"); isExtensionOrigin(origin) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Add("Vary", "Origin")
		}
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Max-Age", "600")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(payload)
}

func httpError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"error": message})
}
