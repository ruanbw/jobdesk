package chat

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"bossapp/internal/store"
)

func TestSyncContextExportsStageAndNote(t *testing.T) {
	st := openTestStore(t)
	svc := newTestService(t)
	svc.SetStore(st)

	now := time.Now().UnixMilli()
	if err := st.UpsertJob(store.Job{
		ID:        "job-stage-1",
		Title:     "高级后端工程师",
		Company:   "云雀科技",
		Salary:    "30-45K",
		FirstSeen: now,
		LastSeen:  now,
	}); err != nil {
		t.Fatalf("upsert job: %v", err)
	}
	if err := st.UpdateJobStage("job-stage-1", store.StageInterview, now); err != nil {
		t.Fatalf("update stage: %v", err)
	}
	if err := st.UpdateJobNote("job-stage-1", "一面问了三道 Go 并发题，二面等通知。"); err != nil {
		t.Fatalf("update note: %v", err)
	}
	if err := st.SetJobPinned("job-stage-1", true); err != nil {
		t.Fatalf("pin job: %v", err)
	}

	dir := filepath.Join(t.TempDir(), "conv-stage")
	if err := svc.SyncContext(dir, "job-stage-1"); err != nil {
		t.Fatalf("SyncContext: %v", err)
	}

	jobsIndex := mustRead(t, filepath.Join(dir, "context", "jobs.md"))
	for _, want := range []string{"阶段", "面试中"} {
		if !strings.Contains(jobsIndex, want) {
			t.Errorf("jobs.md missing %q:\n%s", want, jobsIndex)
		}
	}

	for _, rel := range []string{filepath.Join("context", "jobs", "job-stage-1.md"), filepath.Join("context", "current-job.md")} {
		text := mustRead(t, filepath.Join(dir, rel))
		for _, want := range []string{"求职阶段：面试中", "我的备注", "一面问了三道 Go 并发题", "已手动保留"} {
			if !strings.Contains(text, want) {
				t.Errorf("%s missing %q:\n%s", rel, want, text)
			}
		}
	}

	// 长备注截断到 300 字
	long := strings.Repeat("很长的备注", 200)
	if err := st.UpdateJobNote("job-stage-1", long); err != nil {
		t.Fatalf("update long note: %v", err)
	}
	if err := svc.SyncContext(dir, "job-stage-1"); err != nil {
		t.Fatalf("SyncContext again: %v", err)
	}
	text := mustRead(t, filepath.Join(dir, "context", "current-job.md"))
	idx := strings.Index(text, "## 我的备注")
	if idx < 0 {
		t.Fatalf("missing note section:\n%s", text)
	}
	noteSection := text[idx:]
	if len([]rune(noteSection)) > 340 {
		t.Errorf("note should be truncated, got %d runes", len([]rune(noteSection)))
	}
	if !strings.Contains(noteSection, "…") {
		t.Errorf("truncated note should end with ellipsis:\n%s", noteSection)
	}
}

func TestSyncContextStageDefaultsToViewed(t *testing.T) {
	st := openTestStore(t)
	svc := newTestService(t)
	svc.SetStore(st)

	if err := st.UpsertJob(store.Job{ID: "job-fresh", Title: "测试岗位"}); err != nil {
		t.Fatalf("upsert: %v", err)
	}
	dir := filepath.Join(t.TempDir(), "conv-fresh")
	if err := svc.SyncContext(dir, ""); err != nil {
		t.Fatalf("SyncContext: %v", err)
	}

	jobsIndex := mustRead(t, filepath.Join(dir, "context", "jobs.md"))
	if !strings.Contains(jobsIndex, "仅浏览") {
		t.Errorf("jobs.md should show 仅浏览 for untracked job:\n%s", jobsIndex)
	}

	jobFile := mustRead(t, filepath.Join(dir, "context", "jobs", "job-fresh.md"))
	if strings.Contains(jobFile, "我的备注") {
		t.Errorf("empty note should not emit section:\n%s", jobFile)
	}
	if _, err := os.Stat(filepath.Join(dir, "context", "current-job.md")); !os.IsNotExist(err) {
		t.Errorf("current-job.md should not exist without focus: %v", err)
	}
}
