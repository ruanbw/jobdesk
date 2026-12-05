package store

import (
	"testing"
	"time"
)

func TestJobUpsertVisitAndList(t *testing.T) {
	st := openTemp(t)

	if err := st.UpsertJob(Job{
		ID:          "job-1",
		Title:       "Go 后端工程师",
		Salary:      "30-50K",
		Company:     "测试公司",
		Meta:        []string{"北京", "5年"},
		Tags:        []string{"Go", "Gin"},
		Description: "负责服务端架构",
		URL:         "https://example.test/job/1",
		FirstSeen:   1000,
		LastSeen:    1000,
	}); err != nil {
		t.Fatalf("upsert initial: %v", err)
	}

	// 空字段不应覆盖已有值，LastSeen 取最大值
	if err := st.UpsertJob(Job{
		ID:       "job-1",
		Salary:   "35-55K",
		LastSeen: 2000,
	}); err != nil {
		t.Fatalf("upsert partial: %v", err)
	}

	if err := st.AddVisit("job-1", 3000); err != nil {
		t.Fatalf("add visit: %v", err)
	}

	jobs, err := st.ListJobs(10)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("list jobs = %v, err = %v", jobs, err)
	}
	got := jobs[0]
	if got.Title != "Go 后端工程师" || got.Salary != "35-55K" || got.Company != "测试公司" {
		t.Errorf("unexpected fields: %+v", got)
	}
	if len(got.Meta) != 2 || len(got.Tags) != 2 {
		t.Errorf("meta/tags lost: meta=%v tags=%v", got.Meta, got.Tags)
	}
	if got.Visits != 1 || got.LastSeen != 3000 {
		t.Errorf("visits/lastSeen = %d/%d, want 1/3000", got.Visits, got.LastSeen)
	}
}

func TestResumeAndPrune(t *testing.T) {
	st := openTemp(t)

	if got, err := st.LatestResume(); err != nil || got != nil {
		t.Fatalf("empty resume = %v, err = %v", got, err)
	}

	if err := st.SaveResume(Resume{
		Name:     "张三",
		Sections: []Section{{Key: "work", Label: "工作经历", Text: "Go 后端"}},
		SyncedAt: 1000,
	}); err != nil {
		t.Fatalf("save resume 1: %v", err)
	}
	if err := st.SaveResume(Resume{
		Name:     "张三（新版）",
		Sections: []Section{{Key: "skills", Label: "技能", Text: "Go / Gin / GORM"}},
		SyncedAt: 2000,
	}); err != nil {
		t.Fatalf("save resume 2: %v", err)
	}

	latest, err := st.LatestResume()
	if err != nil || latest == nil {
		t.Fatalf("latest resume = %v, err = %v", latest, err)
	}
	if latest.Name != "张三（新版）" || len(latest.Sections) != 1 || latest.Sections[0].Key != "skills" {
		t.Errorf("unexpected latest resume: %+v", latest)
	}

	now := time.Now()
	oldTs := now.AddDate(0, 0, -40).UnixMilli()
	if err := st.UpsertJob(Job{ID: "old-job", Title: "旧岗位", FirstSeen: oldTs, LastSeen: oldTs}); err != nil {
		t.Fatalf("insert old job: %v", err)
	}
	if err := st.UpsertJob(Job{ID: "new-job", Title: "新岗位", FirstSeen: now.UnixMilli(), LastSeen: now.UnixMilli()}); err != nil {
		t.Fatalf("insert new job: %v", err)
	}

	if err := st.Prune(now); err != nil {
		t.Fatalf("prune: %v", err)
	}
	jobs, err := st.ListJobs(10)
	if err != nil || len(jobs) != 1 || jobs[0].ID != "new-job" {
		t.Fatalf("after prune jobs = %+v, err = %v", jobs, err)
	}
}
