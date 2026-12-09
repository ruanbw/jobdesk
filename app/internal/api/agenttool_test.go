package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"jobdesk/internal/agenttools"
	"jobdesk/internal/appcfg"
	"jobdesk/internal/store"
)

func newAgentToolServer(t *testing.T) (http.Handler, *agenttools.Bridge) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "agent.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	root := t.TempDir()
	providers := appcfg.NewProviderStore(appcfg.Paths{
		Root:      root,
		Providers: filepath.Join(root, "providers.json"),
		Settings:  filepath.Join(root, "settings.json"),
	})
	bridge := agenttools.NewBridge(st)
	return New(st, providers, nil, WithAgentTools(bridge), WithAllowNoToken()), bridge
}

func postAgentTool(t *testing.T, handler http.Handler, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/agent/tool", bytes.NewReader(raw))
	req.Host = "127.0.0.1:7382"
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestAgentToolRequiresToken(t *testing.T) {
	handler, bridge := newAgentToolServer(t)

	rec := postAgentTool(t, handler, "", map[string]any{"tool": "resume_style_get", "args": map[string]any{}})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("无 token 状态码 = %d，期望 401", rec.Code)
	}

	rec = postAgentTool(t, handler, bridge.Token()+"x", map[string]any{"tool": "resume_style_get"})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("错 token 状态码 = %d，期望 401", rec.Code)
	}
}

func TestAgentToolReadsAndUpdatesDesign(t *testing.T) {
	handler, bridge := newAgentToolServer(t)

	var events []map[string]any
	bridge.SetEmitter(func(name string, payload any) {
		if name != agenttools.EventDesign {
			t.Fatalf("事件名 = %s", name)
		}
		events = append(events, payload.(map[string]any))
	})

	// 写类工具要求调用方会话正是绑定会话：登记工作区并在请求里带 sessionDir（与真 MCP 通道一致）
	sessionDir := t.TempDir()
	bridge.BindWorkspace("session-1", sessionDir)
	style := store.ResolveStyle("preset:teal", nil)
	if err := bridge.BindDesign("session-1", 12, "张三", "preset:teal", "青线强调", style, false); err != nil {
		t.Fatal(err)
	}

	rec := postAgentTool(t, handler, bridge.Token(), map[string]any{
		"tool": "resume_style_get",
		"args": map[string]any{},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("get 状态码 = %d: %s", rec.Code, rec.Body.String())
	}
	var getBody struct {
		OK     bool `json:"ok"`
		Result struct {
			Bound         bool   `json:"bound"`
			ResumeID      int64  `json:"resumeId"`
			TemplateTitle string `json:"templateTitle"`
			Presets       []struct {
				ID string `json:"id"`
			} `json:"presets"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &getBody); err != nil {
		t.Fatal(err)
	}
	if !getBody.OK || !getBody.Result.Bound || getBody.Result.ResumeID != 12 {
		t.Fatalf("get 结果不对: %s", rec.Body.String())
	}
	if len(getBody.Result.Presets) != 7 {
		t.Fatalf("内置模板数量 = %d", len(getBody.Result.Presets))
	}

	rec = postAgentTool(t, handler, bridge.Token(), map[string]any{
		"tool":       "resume_style_update",
		"args":       map[string]any{"accentColor": "#2563EB", "fontSize": 9.6},
		"sessionDir": sessionDir,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("update 状态码 = %d: %s", rec.Code, rec.Body.String())
	}
	var updateBody struct {
		Result struct {
			Style struct {
				AccentColor string  `json:"accentColor"`
				FontSize    float64 `json:"fontSize"`
			} `json:"style"`
			Changed []string `json:"changed"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &updateBody); err != nil {
		t.Fatal(err)
	}
	if updateBody.Result.Style.AccentColor != "#2563eb" || updateBody.Result.Style.FontSize != 9.6 {
		t.Fatalf("样式未生效: %s", rec.Body.String())
	}
	if len(updateBody.Result.Changed) != 2 {
		t.Fatalf("changed = %v", updateBody.Result.Changed)
	}
	if len(events) != 1 || events[0]["action"] != "style" {
		t.Fatalf("应广播一次 style 事件，实际 %v", events)
	}
}

func TestAgentToolRejectsInvalidStyleValue(t *testing.T) {
	handler, bridge := newAgentToolServer(t)
	sessionDir := t.TempDir()
	bridge.BindWorkspace("s", sessionDir)
	style := store.ResolveStyle("preset:classic", nil)
	if err := bridge.BindDesign("s", 1, "", "preset:classic", "经典细线", style, false); err != nil {
		t.Fatal(err)
	}

	rec := postAgentTool(t, handler, bridge.Token(), map[string]any{
		"tool":       "resume_style_update",
		"args":       map[string]any{"accentColor": "blue"},
		"sessionDir": sessionDir,
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("非法颜色状态码 = %d，期望 400", rec.Code)
	}
	var body struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Error == "" {
		t.Fatal("应返回错误说明")
	}
}

func TestAgentToolUnboundDesign(t *testing.T) {
	handler, bridge := newAgentToolServer(t)

	rec := postAgentTool(t, handler, bridge.Token(), map[string]any{
		"tool": "resume_design_save",
		"args": map[string]any{},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("未绑定状态码 = %d，期望 400", rec.Code)
	}
}
