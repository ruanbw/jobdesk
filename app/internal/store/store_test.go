package store

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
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

func TestResumeVersionsSwitchAndDelete(t *testing.T) {
	st := openTemp(t)

	r1, err := st.SaveResumeWithID(Resume{
		Name:     "张三",
		Source:   "boss",
		Label:    "BOSS 在线简历",
		Text:     "版本 1",
		SyncedAt: 1000,
	})
	if err != nil {
		t.Fatalf("save r1: %v", err)
	}
	r2, err := st.SaveResumeWithID(Resume{
		Name:     "张三",
		Source:   "pdf",
		Label:    "张三-后端.pdf",
		Text:     "版本 2",
		SyncedAt: 2000,
	})
	if err != nil {
		t.Fatalf("save r2: %v", err)
	}
	r3, err := st.SaveResumeWithID(Resume{
		Name:     "张三",
		Source:   "markdown",
		Label:    "resume-v3.md",
		Text:     "版本 3",
		SyncedAt: 3000,
	})
	if err != nil {
		t.Fatalf("save r3: %v", err)
	}

	// 新写入的 r3 自动成为当前生效
	latest, err := st.LatestResume()
	if err != nil || latest == nil || latest.ID != r3.ID || !latest.IsActive {
		t.Fatalf("expected r3 active, got %+v, err=%v", latest, err)
	}

	// 列表按 synced_at DESC 排序
	list, err := st.ListResumes()
	if err != nil || len(list) != 3 {
		t.Fatalf("list resumes = %+v, err=%v", list, err)
	}
	if list[0].ID != r3.ID || list[1].ID != r2.ID || list[2].ID != r1.ID {
		t.Fatalf("unexpected order: %d, %d, %d", list[0].ID, list[1].ID, list[2].ID)
	}

	// 切换当前生效到 r1
	if err := st.SetActiveResume(r1.ID); err != nil {
		t.Fatalf("set active r1: %v", err)
	}
	latest, err = st.LatestResume()
	if err != nil || latest == nil || latest.ID != r1.ID || !latest.IsActive {
		t.Fatalf("expected r1 active, got %+v, err=%v", latest, err)
	}

	// 删除非生效的 r2，不影响 r1 生效状态
	if err := st.DeleteResume(r2.ID); err != nil {
		t.Fatalf("delete r2: %v", err)
	}
	latest, err = st.LatestResume()
	if err != nil || latest == nil || latest.ID != r1.ID {
		t.Fatalf("deleting inactive should keep r1 active, got %+v", latest)
	}

	// 删除当前生效的 r1，应自动把剩余最新的 r3 设为生效
	if err := st.DeleteResume(r1.ID); err != nil {
		t.Fatalf("delete r1: %v", err)
	}
	latest, err = st.LatestResume()
	if err != nil || latest == nil || latest.ID != r3.ID || !latest.IsActive {
		t.Fatalf("expected r3 promoted to active, got %+v, err=%v", latest, err)
	}

	// 删除最后一份，LatestResume 返回 nil
	if err := st.DeleteResume(r3.ID); err != nil {
		t.Fatalf("delete r3: %v", err)
	}
	latest, err = st.LatestResume()
	if err != nil || latest != nil {
		t.Fatalf("expected nil after deleting all, got %+v, err=%v", latest, err)
	}
}

func TestLegacyResumeTableMigration(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "legacy.db")

	// 模拟老版本数据库：resumes 表没有 source / label / is_active 列
	rawDB, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open raw db: %v", err)
	}
	legacyDDL := `CREATE TABLE resumes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', sections TEXT NOT NULL DEFAULT '[]', text TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', synced_at INTEGER NOT NULL);`
	if err := rawDB.Exec(legacyDDL).Error; err != nil {
		t.Fatalf("create legacy table: %v", err)
	}
	if err := rawDB.Exec(`INSERT INTO resumes (name, phone, email, sections, text, url, synced_at) VALUES ('老用户', '13800138000', 'old@example.com', '[]', '老简历内容', 'https://www.zhipin.com', 1500)`).Error; err != nil {
		t.Fatalf("insert legacy row: %v", err)
	}
	sqlDB, _ := rawDB.DB()
	_ = sqlDB.Close()

	// 通过 Store.Open 自动迁移
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer st.Close()

	// 即使老记录 is_active=0，LatestResume 也能回退返回它，且默认 source='boss'
	latest, err := st.LatestResume()
	if err != nil || latest == nil {
		t.Fatalf("latest after migration = %+v, err=%v", latest, err)
	}
	if latest.Name != "老用户" || latest.Source != "boss" {
		t.Fatalf("unexpected migrated resume: %+v", latest)
	}

	// 新保存一份后，新记录成为 active
	created, err := st.SaveResumeWithID(Resume{
		Name:     "新用户",
		Source:   "markdown",
		Label:    "new.md",
		Text:     "新简历",
		SyncedAt: 2500,
	})
	if err != nil {
		t.Fatalf("save after migration: %v", err)
	}
	if !created.IsActive || created.Source != "markdown" || created.Label != "new.md" {
		t.Fatalf("unexpected created resume: %+v", created)
	}
	list, err := st.ListResumes()
	if err != nil || len(list) != 2 {
		t.Fatalf("expected 2 resumes after migration + save, got %+v, err=%v", list, err)
	}
}

func TestPruneProtectsActiveResume(t *testing.T) {
	st := openTemp(t)

	var oldestID int64
	for i := 1; i <= 25; i++ {
		saved, err := st.SaveResumeWithID(Resume{
			Name:     fmt.Sprintf("候选人-%d", i),
			Source:   "markdown",
			Label:    fmt.Sprintf("v%d.md", i),
			Text:     fmt.Sprintf("内容 %d", i),
			SyncedAt: int64(i * 1000),
		})
		if err != nil {
			t.Fatalf("save %d: %v", i, err)
		}
		if i == 1 {
			oldestID = saved.ID
		}
	}

	// 把最早的第 1 份设为当前生效
	if err := st.SetActiveResume(oldestID); err != nil {
		t.Fatalf("set active oldest: %v", err)
	}

	if err := st.Prune(time.Now()); err != nil {
		t.Fatalf("prune: %v", err)
	}

	list, err := st.ListResumes()
	if err != nil {
		t.Fatalf("list after prune: %v", err)
	}
	if len(list) != maxResumes {
		t.Fatalf("expected %d resumes after prune, got %d", maxResumes, len(list))
	}

	foundOldest := false
	for _, r := range list {
		if r.ID == oldestID {
			foundOldest = true
			if !r.IsActive {
				t.Errorf("oldest resume should remain active")
			}
		}
	}
	if !foundOldest {
		t.Fatalf("active oldest resume (id=%d) was pruned!", oldestID)
	}

	latest, err := st.LatestResume()
	if err != nil || latest == nil || latest.ID != oldestID {
		t.Fatalf("expected oldest active resume from LatestResume, got %+v, err=%v", latest, err)
	}
}
