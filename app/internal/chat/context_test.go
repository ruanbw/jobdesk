package chat

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"bossapp/internal/store"
)

func openTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open test store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestSyncContextNilStoreDegradesGracefully(t *testing.T) {
	svc := newTestService(t)
	dir := filepath.Join(t.TempDir(), "conv-1")

	if err := svc.SyncContext(dir, "job-1"); err != nil {
		t.Fatalf("SyncContext with nil store should not fail: %v", err)
	}
	summary, err := svc.ContextSummary()
	if err != nil {
		t.Fatalf("ContextSummary with nil store should not fail: %v", err)
	}
	if summary.HasResume || summary.JobCount != 0 {
		t.Errorf("unexpected summary for nil store: %+v", summary)
	}
}

func TestSyncContextEmptyStoreWritesPlaceholders(t *testing.T) {
	svc := newTestService(t)
	svc.SetStore(openTestStore(t))

	summary, err := svc.ContextSummary()
	if err != nil {
		t.Fatalf("ContextSummary: %v", err)
	}
	if summary.HasResume || summary.JobCount != 0 {
		t.Errorf("unexpected summary for empty store: %+v", summary)
	}

	dir := filepath.Join(t.TempDir(), "conv-empty")
	if err := svc.SyncContext(dir, ""); err != nil {
		t.Fatalf("SyncContext: %v", err)
	}

	resumeBytes, err := os.ReadFile(filepath.Join(dir, "context", "resume.md"))
	if err != nil {
		t.Fatalf("read resume.md: %v", err)
	}
	if !strings.Contains(string(resumeBytes), "暂未同步") {
		t.Errorf("empty resume.md should note not synced, got: %s", string(resumeBytes))
	}

	jobsBytes, err := os.ReadFile(filepath.Join(dir, "context", "jobs.md"))
	if err != nil {
		t.Fatalf("read jobs.md: %v", err)
	}
	if !strings.Contains(string(jobsBytes), "暂无已同步") {
		t.Errorf("empty jobs.md should note no jobs, got: %s", string(jobsBytes))
	}

	if _, err := os.Stat(filepath.Join(dir, "context", "current-job.md")); !os.IsNotExist(err) {
		t.Errorf("current-job.md should not exist when focusedJobID is empty")
	}
}

func TestSyncContextExportsResumeJobsAndCurrentJob(t *testing.T) {
	st := openTestStore(t)
	svc := newTestService(t)
	svc.SetStore(st)

	syncedAt := time.Date(2026, 5, 1, 10, 30, 0, 0, time.Local).UnixMilli()
	if err := st.SaveResume(store.Resume{
		Name:     "张三",
		Phone:    "13800138000",
		Email:    "zhangsan@example.com",
		URL:      "https://www.zhipin.com/web/geek/resume",
		SyncedAt: syncedAt,
		Sections: []store.Section{
			{Key: "work", Label: "工作经历", Text: "负责 Go 微服务网关，峰值 QPS 5万。"},
			{Key: "skills", Label: "专业技能", Text: "Go / Kubernetes / PostgreSQL"},
		},
	}); err != nil {
		t.Fatalf("save resume: %v", err)
	}

	seen1 := time.Date(2026, 5, 1, 11, 0, 0, 0, time.Local).UnixMilli()
	seen2 := time.Date(2026, 5, 1, 12, 0, 0, 0, time.Local).UnixMilli()
	if err := st.UpsertJob(store.Job{
		ID:          "job-go-1",
		Title:       "高级 Go 后端工程师",
		Salary:      "35-55K",
		Company:     "星辰科技",
		Meta:        []string{"北京", "5-10年", "本科"},
		Tags:        []string{"Go", "高并发", "分布式"},
		Description: "负责核心交易系统研发与稳定性建设。",
		URL:         "https://www.zhipin.com/job_detail/job-go-1.html",
		FirstSeen:   seen1,
		LastSeen:    seen1,
	}); err != nil {
		t.Fatalf("upsert job 1: %v", err)
	}
	if err := st.AddVisit("job-go-1", seen1+1000); err != nil {
		t.Fatalf("add visit: %v", err)
	}
	if err := st.UpsertJob(store.Job{
		ID:          "job-fe-2",
		Title:       "前端架构师",
		Salary:      "40-60K",
		Company:     "未来互联",
		Meta:        []string{"上海", "5年以上"},
		Tags:        []string{"React", "TypeScript"},
		Description: "主导桌面端与 Web 架构演进。",
		URL:         "https://www.zhipin.com/job_detail/job-fe-2.html",
		FirstSeen:   seen2,
		LastSeen:    seen2,
	}); err != nil {
		t.Fatalf("upsert job 2: %v", err)
	}

	summary, err := svc.ContextSummary()
	if err != nil {
		t.Fatalf("ContextSummary: %v", err)
	}
	if !summary.HasResume || summary.ResumeName != "张三" || summary.ResumeSyncedAt != syncedAt || summary.JobCount != 2 {
		t.Fatalf("unexpected summary: %+v", summary)
	}

	dir := filepath.Join(t.TempDir(), "conv-full")
	if err := svc.SyncContext(dir, "job-go-1"); err != nil {
		t.Fatalf("SyncContext: %v", err)
	}

	// 检查 resume.md
	resumeText := mustRead(t, filepath.Join(dir, "context", "resume.md"))
	for _, want := range []string{"张三", "13800138000", "zhangsan@example.com", "## 工作经历", "峰值 QPS 5万", "## 专业技能", "PostgreSQL"} {
		if !strings.Contains(resumeText, want) {
			t.Errorf("resume.md missing %q:\n%s", want, resumeText)
		}
	}

	// 检查 jobs.md
	jobsIndex := mustRead(t, filepath.Join(dir, "context", "jobs.md"))
	for _, want := range []string{"job-go-1", "高级 Go 后端工程师", "星辰科技", "35-55K", "context/jobs/job-go-1.md", "job-fe-2", "context/jobs/job-fe-2.md"} {
		if !strings.Contains(jobsIndex, want) {
			t.Errorf("jobs.md missing %q:\n%s", want, jobsIndex)
		}
	}

	// 检查单岗位详情文件
	job1Detail := mustRead(t, filepath.Join(dir, "context", "jobs", "job-go-1.md"))
	for _, want := range []string{"# 高级 Go 后端工程师", "星辰科技", "35-55K", "Go、高并发、分布式", "负责核心交易系统研发与稳定性建设。", "https://www.zhipin.com/job_detail/job-go-1.html"} {
		if !strings.Contains(job1Detail, want) {
			t.Errorf("job-go-1.md missing %q:\n%s", want, job1Detail)
		}
	}

	// 检查 current-job.md
	currentJob := mustRead(t, filepath.Join(dir, "context", "current-job.md"))
	for _, want := range []string{"当前聚焦岗位：高级 Go 后端工程师", "星辰科技", "负责核心交易系统研发与稳定性建设。"} {
		if !strings.Contains(currentJob, want) {
			t.Errorf("current-job.md missing %q:\n%s", want, currentJob)
		}
	}

	// 岗位更新后再次 SyncContext(dir, "")，应保留并刷新 current-job.md
	if err := st.UpsertJob(store.Job{
		ID:          "job-go-1",
		Salary:      "45-65K",
		Description: "新增 AI 基础设施方向职责。",
		LastSeen:    seen2 + 5000,
	}); err != nil {
		t.Fatalf("update job 1: %v", err)
	}
	if err := svc.SyncContext(dir, ""); err != nil {
		t.Fatalf("refresh SyncContext: %v", err)
	}
	refreshedCurrent := mustRead(t, filepath.Join(dir, "context", "current-job.md"))
	if !strings.Contains(refreshedCurrent, "45-65K") || !strings.Contains(refreshedCurrent, "新增 AI 基础设施方向职责。") {
		t.Errorf("refreshed current-job.md should contain updated fields:\n%s", refreshedCurrent)
	}
}

func TestSyncContextCapsDetailedJobFilesAt50(t *testing.T) {
	st := openTestStore(t)
	svc := newTestService(t)
	svc.SetStore(st)

	base := time.Now().UnixMilli() - 100_000
	for i := 1; i <= 55; i++ {
		ts := base + int64(i*1000)
		if err := st.UpsertJob(store.Job{
			ID:          fmt.Sprintf("job-%03d", i),
			Title:       fmt.Sprintf("岗位 %03d", i),
			Company:     "批量公司",
			Description: fmt.Sprintf("JD 内容 %03d", i),
			FirstSeen:   ts,
			LastSeen:    ts,
		}); err != nil {
			t.Fatalf("upsert job %d: %v", i, err)
		}
	}

	dir := filepath.Join(t.TempDir(), "conv-55")
	// 预先放一个旧的冗余文件，验证刷新后会被清理
	stalePath := filepath.Join(dir, "context", "jobs", "stale-job.md")
	if err := os.MkdirAll(filepath.Dir(stalePath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(stalePath, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := svc.SyncContext(dir, ""); err != nil {
		t.Fatalf("SyncContext: %v", err)
	}

	entries, err := os.ReadDir(filepath.Join(dir, "context", "jobs"))
	if err != nil {
		t.Fatalf("read jobs dir: %v", err)
	}
	if len(entries) != maxContextJobFiles {
		t.Fatalf("exported job detail files = %d, want %d", len(entries), maxContextJobFiles)
	}
	if _, err := os.Stat(stalePath); !os.IsNotExist(err) {
		t.Errorf("stale job file should be removed after sync")
	}

	jobsIndex := mustRead(t, filepath.Join(dir, "context", "jobs.md"))
	if !strings.Contains(jobsIndex, "job-055") || !strings.Contains(jobsIndex, "job-001") {
		t.Errorf("jobs.md should list all 55 jobs")
	}
	if !strings.Contains(jobsIndex, "context/jobs/job-055.md") {
		t.Errorf("newest job should have detail path in jobs.md")
	}
	if strings.Contains(jobsIndex, "context/jobs/job-001.md") {
		t.Errorf("oldest job beyond 50 should not have detail path in jobs.md")
	}
}

func TestSafeJobFilenameAndCollisionHandling(t *testing.T) {
	cases := []struct {
		input string
	}{
		{"job-123_ABC"},
		{"../../etc/passwd"},
		{"../.."},
		{"a/b\\c:d*e?f"},
		{"   "},
		{""},
		{strings.Repeat("x", 120)},
	}

	for _, tc := range cases {
		got := safeJobFilename(tc.input)
		if got == "" {
			t.Errorf("safeJobFilename(%q) returned empty", tc.input)
		}
		if strings.Contains(got, "/") || strings.Contains(got, "\\") || strings.Contains(got, "..") {
			t.Errorf("safeJobFilename(%q) = %q contains unsafe path tokens", tc.input, got)
		}
		if len(got) > 80 {
			t.Errorf("safeJobFilename(%q) length = %d > 80", tc.input, len(got))
		}
	}

	if got := safeJobFilename("job-123_ABC"); got != "job-123_ABC" {
		t.Errorf("normal id should remain readable, got %q", got)
	}

	// 验证同目录导出冲突的非法 ID 不会互相覆盖，也不会逃逸出 context/jobs/
	st := openTestStore(t)
	svc := newTestService(t)
	svc.SetStore(st)

	now := time.Now().UnixMilli()
	ids := []string{"../../etc/passwd", "a/b", "a_b", "../.."}
	for i, id := range ids {
		if err := st.UpsertJob(store.Job{
			ID:          id,
			Title:       fmt.Sprintf("岗位-%d", i),
			Description: fmt.Sprintf("描述-%d", i),
			FirstSeen:   now + int64(i),
			LastSeen:    now + int64(i),
		}); err != nil {
			t.Fatalf("upsert %q: %v", id, err)
		}
	}

	dir := filepath.Join(t.TempDir(), "conv-unsafe")
	if err := svc.SyncContext(dir, "../../etc/passwd"); err != nil {
		t.Fatalf("SyncContext: %v", err)
	}

	entries, err := os.ReadDir(filepath.Join(dir, "context", "jobs"))
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	if len(entries) != len(ids) {
		t.Fatalf("expected %d distinct safe files, got %d", len(ids), len(entries))
	}

	currentJob := mustRead(t, filepath.Join(dir, "context", "current-job.md"))
	if !strings.Contains(currentJob, "岗位-0") {
		t.Errorf("current-job.md should match focused unsafe ID job, got:\n%s", currentJob)
	}
}

func TestDefaultChatPromptMentionsContextFiles(t *testing.T) {
	for _, want := range []string{"context/resume.md", "context/jobs.md", "context/jobs/*.md", "context/current-job.md"} {
		if !strings.Contains(DefaultChatPrompt, want) {
			t.Errorf("DefaultChatPrompt missing %q", want)
		}
	}
}

func TestSyncContextExportsMatchAndLastGreeting(t *testing.T) {
	st := openTestStore(t)
	svc := newTestService(t)
	svc.SetStore(st)

	now := time.Now().UnixMilli()
	if err := st.UpsertJob(store.Job{
		ID:          "job-assessed-1",
		Title:       "云原生 Go 开发",
		Salary:      "35-50K",
		Company:     "极光云",
		Description: "负责 K8s Operator 与控制面研发。",
		FirstSeen:   now,
		LastSeen:    now,
	}); err != nil {
		t.Fatalf("upsert job: %v", err)
	}
	if err := st.SaveJobGreeting(
		"job-assessed-1",
		"medium",
		[]string{"缺少 Operator 实战"},
		[]string{"Go 后端高并发", "Docker 容器化"},
		"您好，关注到贵司云原生 Go 岗，我有 4 年 Go 控制面与容器化经验，想了解团队目前核心方向。",
		now+1000,
	); err != nil {
		t.Fatalf("SaveJobGreeting: %v", err)
	}

	dir := filepath.Join(t.TempDir(), "conv-assessed")
	if err := svc.SyncContext(dir, "job-assessed-1"); err != nil {
		t.Fatalf("SyncContext: %v", err)
	}

	jobsIndex := mustRead(t, filepath.Join(dir, "context", "jobs.md"))
	if !strings.Contains(jobsIndex, "匹配度") || !strings.Contains(jobsIndex, "方向相关") {
		t.Errorf("jobs.md should include match level column and value:\n%s", jobsIndex)
	}

	for _, rel := range []string{filepath.Join("context", "jobs", "job-assessed-1.md"), filepath.Join("context", "current-job.md")} {
		text := mustRead(t, filepath.Join(dir, rel))
		for _, want := range []string{"方向相关", "缺少 Operator 实战", "Go 后端高并发", "最近生成的打招呼语", "我有 4 年 Go 控制面与容器化经验"} {
			if !strings.Contains(text, want) {
				t.Errorf("%s missing %q:\n%s", rel, want, text)
			}
		}
	}
}

func mustRead(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(data)
}
