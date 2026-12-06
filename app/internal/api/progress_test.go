package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"bossapp/internal/appcfg"
	"bossapp/internal/store"
)

func TestJobStageAndNoteEndpoints(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "stage.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if err := st.UpsertJob(store.Job{ID: "j1", Title: "Go 工程师"}); err != nil {
		t.Fatal(err)
	}

	root := t.TempDir()
	providers := appcfg.NewProviderStore(appcfg.Paths{
		Root:      root,
		Providers: filepath.Join(root, "providers.json"),
		Settings:  filepath.Join(root, "settings.json"),
	})
	handler := New(st, providers, nil)

	// 1. 合法阶段更新
	stageBody := `{"jobId":"j1","stage":"applied"}`
	stageReq := httptest.NewRequest(http.MethodPost, "/api/jobs/stage", bytes.NewBufferString(stageBody))
	stageReq.Header.Set("Content-Type", "application/json")
	stageRec := httptest.NewRecorder()
	handler.ServeHTTP(stageRec, stageReq)
	if stageRec.Code != http.StatusOK {
		t.Fatalf("stage status=%d body=%s", stageRec.Code, stageRec.Body.String())
	}

	job, err := st.GetJob("j1")
	if err != nil || job == nil {
		t.Fatalf("get job: %v", err)
	}
	if job.Stage != store.StageApplied {
		t.Errorf("stage = %q, want applied", job.Stage)
	}

	// 2. 非法阶段返回 400
	badReq := httptest.NewRequest(http.MethodPost, "/api/jobs/stage", bytes.NewBufferString(`{"jobId":"j1","stage":"bogus"}`))
	badReq.Header.Set("Content-Type", "application/json")
	badRec := httptest.NewRecorder()
	handler.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Errorf("invalid stage status=%d, want 400", badRec.Code)
	}

	// 3. 缺少 jobId 返回 400
	missingReq := httptest.NewRequest(http.MethodPost, "/api/jobs/stage", bytes.NewBufferString(`{"stage":"saved"}`))
	missingReq.Header.Set("Content-Type", "application/json")
	missingRec := httptest.NewRecorder()
	handler.ServeHTTP(missingRec, missingReq)
	if missingRec.Code != http.StatusBadRequest {
		t.Errorf("missing jobId status=%d, want 400", missingRec.Code)
	}

	// 4. 备注写入
	noteBody := `{"jobId":"j1","note":"周三下午一面，HR 微信 abc"}`
	noteReq := httptest.NewRequest(http.MethodPost, "/api/jobs/note", bytes.NewBufferString(noteBody))
	noteReq.Header.Set("Content-Type", "application/json")
	noteRec := httptest.NewRecorder()
	handler.ServeHTTP(noteRec, noteReq)
	if noteRec.Code != http.StatusOK {
		t.Fatalf("note status=%d body=%s", noteRec.Code, noteRec.Body.String())
	}

	job, _ = st.GetJob("j1")
	if job == nil || job.Note != "周三下午一面，HR 微信 abc" {
		t.Errorf("note = %q", job.Note)
	}

	// 5. 未知岗位备注返回 400
	unknownReq := httptest.NewRequest(http.MethodPost, "/api/jobs/note", bytes.NewBufferString(`{"jobId":"missing","note":"x"}`))
	unknownReq.Header.Set("Content-Type", "application/json")
	unknownRec := httptest.NewRecorder()
	handler.ServeHTTP(unknownRec, unknownReq)
	if unknownRec.Code != http.StatusBadRequest {
		t.Errorf("unknown job note status=%d, want 400", unknownRec.Code)
	}

	// 6. 列表接口带上进度字段
	listReq := httptest.NewRequest(http.MethodGet, "/api/jobs", nil)
	listRec := httptest.NewRecorder()
	handler.ServeHTTP(listRec, listReq)
	var parsed struct {
		Jobs []store.Job `json:"jobs"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("unmarshal jobs: %v", err)
	}
	if len(parsed.Jobs) != 1 || parsed.Jobs[0].Stage != store.StageApplied || parsed.Jobs[0].Note == "" {
		t.Errorf("unexpected jobs payload: %+v", parsed.Jobs)
	}
}
