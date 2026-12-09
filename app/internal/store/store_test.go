package store

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"os"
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

	if err := st.UpsertJob(Job{
		ID:       "job-1",
		Salary:   "35-55K",
		LastSeen: 2000,
	}); err != nil {
		t.Fatalf("upsert partial: %v", err)
	}

	if err := st.AddVisit("job-1", 3000, ""); err != nil {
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

	latest, err := st.LatestResume()
	if err != nil || latest == nil || latest.ID != r3.ID || !latest.IsActive {
		t.Fatalf("expected r3 active, got %+v, err=%v", latest, err)
	}

	list, err := st.ListResumes()
	if err != nil || len(list) != 3 {
		t.Fatalf("list resumes = %+v, err=%v", list, err)
	}
	if list[0].ID != r3.ID || list[1].ID != r2.ID || list[2].ID != r1.ID {
		t.Fatalf("unexpected order: %d, %d, %d", list[0].ID, list[1].ID, list[2].ID)
	}

	if err := st.SetActiveResume(r1.ID); err != nil {
		t.Fatalf("set active r1: %v", err)
	}
	latest, err = st.LatestResume()
	if err != nil || latest == nil || latest.ID != r1.ID || !latest.IsActive {
		t.Fatalf("expected r1 active, got %+v, err=%v", latest, err)
	}

	if err := st.DeleteResume(r2.ID); err != nil {
		t.Fatalf("delete r2: %v", err)
	}
	latest, err = st.LatestResume()
	if err != nil || latest == nil || latest.ID != r1.ID {
		t.Fatalf("deleting inactive should keep r1 active, got %+v", latest)
	}

	if err := st.DeleteResume(r1.ID); err != nil {
		t.Fatalf("delete r1: %v", err)
	}
	latest, err = st.LatestResume()
	if err != nil || latest == nil || latest.ID != r3.ID || !latest.IsActive {
		t.Fatalf("expected r3 promoted to active, got %+v, err=%v", latest, err)
	}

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

	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer st.Close()

	latest, err := st.LatestResume()
	if err != nil || latest == nil {
		t.Fatalf("latest after migration = %+v, err=%v", latest, err)
	}
	if latest.Name != "老用户" || latest.Source != "boss" {
		t.Fatalf("unexpected migrated resume: %+v", latest)
	}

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

func TestLegacyJobsTableMigration(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "legacy-jobs.db")

	rawDB, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open raw db: %v", err)
	}
	legacyDDL := `CREATE TABLE jobs (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', salary TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '[]', tags TEXT NOT NULL DEFAULT '[]', description TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', visits INTEGER NOT NULL DEFAULT 0, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL);`
	if err := rawDB.Exec(legacyDDL).Error; err != nil {
		t.Fatalf("create legacy jobs table: %v", err)
	}
	if err := rawDB.Exec(`INSERT INTO jobs (id, title, salary, company, meta, tags, description, url, visits, first_seen, last_seen) VALUES ('legacy-1', '老岗位', '25-40K', '旧公司', '["北京"]', '["Go"]', '职位描述', 'https://example.test/job/legacy-1', 2, 1000, 2000)`).Error; err != nil {
		t.Fatalf("insert legacy job: %v", err)
	}
	sqlDB, _ := rawDB.DB()
	_ = sqlDB.Close()

	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer st.Close()

	job, err := st.GetJob("legacy-1")
	if err != nil || job == nil {
		t.Fatalf("get legacy job = %+v, err=%v", job, err)
	}
	if job.MatchLevel != "" || job.LastGreeting != "" || job.GreetingUpdatedAt != 0 {
		t.Errorf("unexpected default match fields: %+v", job)
	}
	if job.MatchGaps == nil || len(job.MatchGaps) != 0 || job.MatchTransferable == nil || len(job.MatchTransferable) != 0 {
		t.Errorf("match slices should be non-nil empty: gaps=%#v transferable=%#v", job.MatchGaps, job.MatchTransferable)
	}

	if err := st.SaveJobGreeting("legacy-1", "high", []string{"缺 K8s 经验"}, []string{"高并发架构"}, "您好，应聘老岗位。", 5000); err != nil {
		t.Fatalf("save greeting on migrated job: %v", err)
	}
	updated, err := st.GetJob("legacy-1")
	if err != nil || updated == nil {
		t.Fatalf("get updated legacy job: %+v, err=%v", updated, err)
	}
	if updated.MatchLevel != "high" || len(updated.MatchGaps) != 1 || updated.MatchGaps[0] != "缺 K8s 经验" ||
		len(updated.MatchTransferable) != 1 || updated.MatchTransferable[0] != "高并发架构" ||
		updated.LastGreeting != "您好，应聘老岗位。" || updated.GreetingUpdatedAt != 5000 {
		t.Errorf("migrated job greeting not saved properly: %+v", updated)
	}
}

func TestSaveJobGreetingAndUpsertPreservesMatch(t *testing.T) {
	st := openTemp(t)

	if err := st.UpsertJob(Job{
		ID:          "job-match-1",
		Title:       "Go 架构师",
		Salary:      "40-60K",
		Company:     "星辰科技",
		Meta:        []string{"上海", "5-10年"},
		Tags:        []string{"Go", "微服务"},
		Description: "负责分布式网关建设",
		URL:         "https://example.test/job/match-1",
		FirstSeen:   1000,
		LastSeen:    1000,
	}); err != nil {
		t.Fatalf("upsert initial: %v", err)
	}

	if err := st.SaveJobGreeting(
		"job-match-1",
		"low",
		[]string{"无 C++ 经验", "无 Qt 经验"},
		[]string{"并发调优", "工程化能力"},
		"您好，看到贵司 Go 架构师岗位，虽偏不同栈但具备扎实并发调优经验。",
		9000,
	); err != nil {
		t.Fatalf("SaveJobGreeting: %v", err)
	}

	if err := st.UpsertJob(Job{
		ID:       "job-match-1",
		Title:    "Go 架构师（核心团队）",
		Salary:   "45-65K",
		LastSeen: 12000,
	}); err != nil {
		t.Fatalf("re-upsert job: %v", err)
	}

	got, err := st.GetJob("job-match-1")
	if err != nil || got == nil {
		t.Fatalf("GetJob = %+v, err=%v", got, err)
	}
	if got.Title != "Go 架构师（核心团队）" || got.Salary != "45-65K" || got.LastSeen != 12000 {
		t.Errorf("basic fields should update: %+v", got)
	}
	if got.MatchLevel != "low" || len(got.MatchGaps) != 2 || got.MatchGaps[0] != "无 C++ 经验" ||
		len(got.MatchTransferable) != 2 || got.MatchTransferable[1] != "工程化能力" ||
		got.LastGreeting != "您好，看到贵司 Go 架构师岗位，虽偏不同栈但具备扎实并发调优经验。" ||
		got.GreetingUpdatedAt != 9000 {
		t.Errorf("UpsertJob overwrote match/greeting fields: %+v", got)
	}

	list, err := st.ListJobs(10)
	if err != nil || len(list) != 1 {
		t.Fatalf("ListJobs = %+v, err=%v", list, err)
	}
	if list[0].MatchLevel != "low" || list[0].LastGreeting == "" || len(list[0].MatchGaps) != 2 {
		t.Errorf("ListJobs missing match/greeting: %+v", list[0])
	}

	if err := st.SaveJobGreeting("not-exist-yet", "high", nil, nil, "hello", 10000); err != nil {
		t.Errorf("SaveJobGreeting on missing job should ignore rows affected=0, got: %v", err)
	}
}

func TestListJobsKeepsProtectedBeyondCap(t *testing.T) {
	st := openTemp(t)

	// 205 条普通浏览记录，last_seen 递增
	for i := 0; i < 205; i++ {
		if err := st.UpsertJob(Job{
			ID:        fmt.Sprintf("viewed-%03d", i),
			Title:     fmt.Sprintf("岗位 %d", i),
			FirstSeen: int64(1000 + i),
			LastSeen:  int64(1000 + i),
		}); err != nil {
			t.Fatalf("upsert viewed %d: %v", i, err)
		}
	}
	// 两条老岗位：一条置顶、一条已投递，都远早于上面 205 条
	for _, job := range []Job{
		{ID: "pinned-old", Title: "置顶岗位", FirstSeen: 1, LastSeen: 1},
		{ID: "applied-old", Title: "已投递岗位", FirstSeen: 2, LastSeen: 2},
	} {
		if err := st.UpsertJob(job); err != nil {
			t.Fatalf("upsert %s: %v", job.ID, err)
		}
	}
	if err := st.SetJobPinned("pinned-old", true); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateJobStage("applied-old", StageApplied, 3000); err != nil {
		t.Fatal(err)
	}

	jobs, err := st.ListJobs(maxJobs)
	if err != nil {
		t.Fatalf("list jobs: %v", err)
	}
	if len(jobs) != maxJobs {
		t.Fatalf("len = %d, want %d", len(jobs), maxJobs)
	}

	found := map[string]bool{}
	for _, job := range jobs {
		found[job.ID] = true
	}
	for _, id := range []string{"pinned-old", "applied-old"} {
		if !found[id] {
			t.Errorf("protected job %q was cut off by the %d cap", id, maxJobs)
		}
	}
	if !found["viewed-204"] {
		t.Error("newest viewed job should still be listed")
	}
}

// 更新前的数据库快照：VACUUM INTO 出来的库必须能独立打开、数据在，且只留最近几份。
func TestBackupToSnapshot(t *testing.T) {
	st := openTemp(t)
	if err := st.UpsertJob(Job{ID: "job-backup", Title: "备份测试岗位", URL: "https://example.test/job/backup"}); err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	path, err := st.BackupTo(dir, "pre-0.3.0")
	if err != nil {
		t.Fatalf("备份: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("快照不存在: %v", err)
	}
	if info.Size() == 0 {
		t.Fatal("快照是空文件")
	}

	// 快照能单独打开，且带着备份时的数据
	snap, err := Open(path)
	if err != nil {
		t.Fatalf("打开快照: %v", err)
	}
	defer snap.Close()
	jobs, err := snap.ListJobs(10)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, j := range jobs {
		if j.ID == "job-backup" {
			found = true
		}
	}
	if !found {
		t.Error("快照里没有备份前的数据")
	}

	// 只保留 keepBackups 份
	for i := 0; i < keepBackups+2; i++ {
		if _, err := st.BackupTo(dir, fmt.Sprintf("b%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var n int
	for _, e := range entries {
		if filepath.Ext(e.Name()) == ".db" {
			n++
		}
	}
	if n > keepBackups {
		t.Errorf("备份文件 %d 份，最多应有 %d 份", n, keepBackups)
	}
}

func TestJobSourceUpsert(t *testing.T) {
	st := openTemp(t)
	defer st.Close()

	if err := st.UpsertJob(Job{ID: "job-liepin", Source: "liepin", Title: "Java 开发工程师"}); err != nil {
		t.Fatalf("upsert liepin: %v", err)
	}
	// 增量上报只带薪资、不带 source：已入库的来源不能被改回 boss
	if err := st.UpsertJob(Job{ID: "job-liepin", Salary: "30-50K"}); err != nil {
		t.Fatalf("upsert partial: %v", err)
	}
	// 未知来源收敛成 boss，老扩展不带 source 也落 boss
	if err := st.UpsertJob(Job{ID: "job-unknown", Source: "51job", Title: "未知来源岗位"}); err != nil {
		t.Fatalf("upsert unknown source: %v", err)
	}
	if err := st.UpsertJob(Job{ID: "job-legacy", Title: "老扩展岗位"}); err != nil {
		t.Fatalf("upsert legacy: %v", err)
	}
	if err := st.UpsertJob(Job{ID: "job-zhilian", Source: " ZHiLian ", Title: "前端开发工程师"}); err != nil {
		t.Fatalf("upsert zhilian: %v", err)
	}

	jobs, err := st.ListJobs(10)
	if err != nil {
		t.Fatalf("list jobs: %v", err)
	}

	got := make(map[string]string, len(jobs))
	for _, job := range jobs {
		got[job.ID] = job.Source
	}
	want := map[string]string{
		"job-liepin":  "liepin",
		"job-unknown": "boss",
		"job-legacy":  "boss",
		"job-zhilian": "zhilian",
	}
	for id, source := range want {
		if got[id] != source {
			t.Errorf("%s source = %q, want %q", id, got[id], source)
		}
	}
}

func TestLegacyJobTableAddsSource(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "legacy-jobs.db")

	rawDB, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open raw db: %v", err)
	}
	// 早期版本没有 source 列
	legacyDDL := `CREATE TABLE jobs (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', salary TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '[]', tags TEXT NOT NULL DEFAULT '[]', description TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', visits INTEGER NOT NULL DEFAULT 0, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL);`
	if err := rawDB.Exec(legacyDDL).Error; err != nil {
		t.Fatalf("create legacy jobs: %v", err)
	}
	if err := rawDB.Exec(`INSERT INTO jobs (id, title, first_seen, last_seen) VALUES ('old-1', '老岗位', 1000, 1000)`).Error; err != nil {
		t.Fatalf("insert legacy job: %v", err)
	}
	sqlDB, _ := rawDB.DB()
	_ = sqlDB.Close()

	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer st.Close()

	jobs, err := st.ListJobs(10)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("list after migration = %+v, err=%v", jobs, err)
	}
	if jobs[0].Source != "boss" {
		t.Fatalf("legacy job source = %q, want boss", jobs[0].Source)
	}
}

// 空简历（无文本/分区/doc 内容）不能保存：此前会停用当前活动简历并新建空活动版，后续生成全走空简历。
func TestSaveEmptyResumeRejected(t *testing.T) {
	st := openTemp(t)
	defer st.Close()

	if err := st.SaveResume(Resume{Name: "只有名字"}); err == nil {
		t.Fatal("仅有姓名的空简历应被拒绝")
	}
	if err := st.SaveResume(Resume{}); err == nil {
		t.Fatal("全空简历应被拒绝")
	}
	// 未来的 syncedAt 应被钳到当前时间，而不是长期霸占 LatestResume 排序最前面
	future := nowMillis() + 24*3600*1000
	saved, err := st.SaveResumeWithID(Resume{Name: "未来时间", Text: "正文", SyncedAt: future})
	if err != nil {
		t.Fatal(err)
	}
	if saved.SyncedAt > nowMillis()+60_000 {
		t.Fatalf("未来 syncedAt 应被钳制，实际 %d", saved.SyncedAt)
	}
}

// pruneBackups 只清本程序生成的备份并按时间戳留最新 keep 份：无关 .db 与刚生成的文件都不动。
func TestPruneBackupsKeepsForeignAndNewest(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{
		"pre-20250101-000000.db", "pre-20250102-000000.db", "pre-20250103-000000.db", "pre-20250104-000000.db",
		"other.db", "keepme.txt",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	newest := filepath.Join(dir, "pre-20250101-000000.db") // 假定刚生成的文件（时间戳最旧时也不能删）
	pruneBackups(dir, 3, newest)

	for _, name := range []string{"other.db", "keepme.txt", "pre-20250101-000000.db", "pre-20250104-000000.db", "pre-20250103-000000.db", "pre-20250102-000000.db"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("%s 应保留: %v", name, err)
		}
	}
}

// visit 幂等：同一 clientOpID 重复提交（扩展超时丢响应重试）只计一次，计数不翻倍。
func TestAddVisitIdempotentByClientOpID(t *testing.T) {
	st := openTemp(t)
	defer st.Close()

	if err := st.UpsertJob(Job{ID: "job-idem", Title: "幂等测试岗", URL: "https://example.test/job/idem"}); err != nil {
		t.Fatal(err)
	}
	if err := st.AddVisit("job-idem", 1000, "op-1"); err != nil {
		t.Fatal(err)
	}
	if err := st.AddVisit("job-idem", 1000, "op-1"); err != nil {
		t.Fatal(err)
	}
	if err := st.AddVisit("job-idem", 2000, "op-2"); err != nil {
		t.Fatal(err)
	}
	job, err := st.GetJob("job-idem")
	if err != nil || job == nil {
		t.Fatalf("GetJob: %v", err)
	}
	if job.Visits != 2 {
		t.Fatalf("同幂等键应只计一次，Visits=%d，想要 2", job.Visits)
	}
}
