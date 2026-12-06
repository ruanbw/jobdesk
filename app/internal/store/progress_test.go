package store

import (
	"math"
	"path/filepath"
	"testing"
	"time"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(filepath.Join(t.TempDir(), "progress.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestValidStageAndLabels(t *testing.T) {
	for _, stage := range []string{StageNone, StageSaved, StageGreeted, StageApplied, StageInterview, StageOffer, StageRejected, StageIgnored} {
		if !ValidStage(stage) {
			t.Errorf("ValidStage(%q) = false, want true", stage)
		}
	}
	for _, stage := range []string{"unknown", "OFFER", " rejected"} {
		if ValidStage(stage) {
			t.Errorf("ValidStage(%q) = true, want false", stage)
		}
	}
	if StageLabel(StageNone) != "仅浏览" || StageLabel(StageInterview) != "面试中" {
		t.Errorf("unexpected labels: %q %q", StageLabel(StageNone), StageLabel(StageInterview))
	}
}

func TestUpdateJobStageWritesEvents(t *testing.T) {
	st := openTestStore(t)
	now := time.Now().UnixMilli()
	if err := st.UpsertJob(Job{ID: "j1", Title: "Go 工程师"}); err != nil {
		t.Fatal(err)
	}

	if err := st.UpdateJobStage("j1", "bogus", now); err == nil {
		t.Fatal("invalid stage should fail")
	}
	if err := st.UpdateJobStage("missing", StageSaved, now); err == nil {
		t.Fatal("unknown job should fail")
	}

	if err := st.UpdateJobStage("j1", StageSaved, now); err != nil {
		t.Fatalf("update stage: %v", err)
	}
	if err := st.UpdateJobStage("j1", StageSaved, now+1000); err != nil {
		t.Fatalf("update same stage: %v", err)
	}

	job, err := st.GetJob("j1")
	if err != nil || job == nil {
		t.Fatalf("get job: %v %v", job, err)
	}
	if job.Stage != StageSaved || job.StageUpdatedAt != now {
		t.Errorf("job stage = %q at %d, want %q at %d", job.Stage, job.StageUpdatedAt, StageSaved, now)
	}

	events, err := st.ListJobEvents("j1")
	if err != nil {
		t.Fatalf("list events: %v", err)
	}
	if len(events) != 1 {
		t.Fatalf("events = %d, want 1 (%+v)", len(events), events)
	}
	if events[0].FromStage != StageNone || events[0].ToStage != StageSaved || events[0].Kind != "manual" {
		t.Errorf("unexpected event: %+v", events[0])
	}
}

func TestUpdateJobNoteAndPin(t *testing.T) {
	st := openTestStore(t)
	if err := st.UpsertJob(Job{ID: "j1", Title: "架构师"}); err != nil {
		t.Fatal(err)
	}

	if err := st.UpdateJobNote("j1", "  HR 说周三下午面  "); err != nil {
		t.Fatalf("update note: %v", err)
	}
	if err := st.UpdateJobNote("missing", "x"); err == nil {
		t.Fatal("note on unknown job should fail")
	}

	long := make([]rune, 4500)
	for i := range long {
		long[i] = 'a'
	}
	if err := st.UpdateJobNote("j1", string(long)); err != nil {
		t.Fatalf("update long note: %v", err)
	}

	if err := st.SetJobPinned("j1", true); err != nil {
		t.Fatalf("pin: %v", err)
	}
	job, err := st.GetJob("j1")
	if err != nil || job == nil {
		t.Fatalf("get job: %v", err)
	}
	if len([]rune(job.Note)) != maxNoteRunes {
		t.Errorf("note length = %d, want %d", len([]rune(job.Note)), maxNoteRunes)
	}
	if !job.Pinned {
		t.Error("job should be pinned")
	}
	if !IsProtected(*job) {
		t.Error("pinned job should be protected")
	}
}

func TestSaveJobGreetingAutoAdvancesStage(t *testing.T) {
	st := openTestStore(t)
	now := time.Now().UnixMilli()

	if err := st.UpsertJob(Job{ID: "j1", Title: "A"}); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveJobGreeting("j1", "high", []string{"K8s"}, []string{"Go"}, "你好", now); err != nil {
		t.Fatalf("save greeting: %v", err)
	}
	job, _ := st.GetJob("j1")
	if job == nil || job.Stage != StageGreeted {
		t.Fatalf("stage = %v, want greeted", job)
	}

	if err := st.UpsertJob(Job{ID: "j2", Title: "B"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateJobStage("j2", StageSaved, now); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveJobGreeting("j2", "medium", nil, nil, "您好", now); err != nil {
		t.Fatal(err)
	}
	job2, _ := st.GetJob("j2")
	if job2 == nil || job2.Stage != StageGreeted {
		t.Fatalf("stage = %v, want greeted", job2)
	}

	if err := st.UpsertJob(Job{ID: "j3", Title: "C"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateJobStage("j3", StageInterview, now); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveJobGreeting("j3", "low", nil, nil, "hi", now); err != nil {
		t.Fatal(err)
	}
	job3, _ := st.GetJob("j3")
	if job3 == nil || job3.Stage != StageInterview {
		t.Fatalf("stage = %v, want interviewing", job3)
	}

	events, err := st.ListJobEvents("j1")
	if err != nil {
		t.Fatalf("list events: %v", err)
	}
	if len(events) != 1 || events[0].Kind != "auto" || events[0].ToStage != StageGreeted {
		t.Errorf("unexpected auto event: %+v", events)
	}
}

func TestPruneProtectsTrackedJobs(t *testing.T) {
	st := openTestStore(t)
	old := time.Now().AddDate(0, 0, -60).UnixMilli()

	for _, id := range []string{"viewed", "saved", "ignored", "pinned"} {
		if err := st.UpsertJob(Job{ID: id, Title: id, LastSeen: old}); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.UpdateJobStage("saved", StageSaved, old); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateJobStage("ignored", StageIgnored, old); err != nil {
		t.Fatal(err)
	}
	if err := st.SetJobPinned("pinned", true); err != nil {
		t.Fatal(err)
	}

	if err := st.Prune(time.Now()); err != nil {
		t.Fatalf("prune: %v", err)
	}

	for _, id := range []string{"saved", "pinned"} {
		job, err := st.GetJob(id)
		if err != nil {
			t.Fatal(err)
		}
		if job == nil {
			t.Errorf("%s should be protected from prune", id)
		}
	}
	for _, id := range []string{"viewed", "ignored"} {
		job, err := st.GetJob(id)
		if err != nil {
			t.Fatal(err)
		}
		if job != nil {
			t.Errorf("%s should be pruned", id)
		}
	}

	if events, err := st.ListJobEvents("viewed"); err != nil || len(events) != 0 {
		t.Errorf("events for pruned job = %v, err = %v", events, err)
	}
}

func TestFunnelAndStageStats(t *testing.T) {
	st := openTestStore(t)
	now := time.Now().UnixMilli()
	stages := map[string]string{
		"a": StageNone,
		"b": StageSaved,
		"c": StageGreeted,
		"d": StageApplied,
		"e": StageInterview,
		"f": StageOffer,
		"g": StageRejected,
		"h": StageIgnored,
	}
	for id, stage := range stages {
		if err := st.UpsertJob(Job{ID: id, Title: id}); err != nil {
			t.Fatal(err)
		}
		if stage != StageNone {
			if err := st.UpdateJobStage(id, stage, now); err != nil {
				t.Fatal(err)
			}
		}
	}

	stats, err := st.StageStats()
	if err != nil {
		t.Fatalf("stage stats: %v", err)
	}
	if stats[StageNone] != 1 || stats[StageOffer] != 1 {
		t.Errorf("unexpected stage stats: %+v", stats)
	}

	funnel, err := st.Funnel()
	if err != nil {
		t.Fatalf("funnel: %v", err)
	}
	if funnel.Total != 8 {
		t.Errorf("total = %d, want 8", funnel.Total)
	}
	if funnel.Greeted != 5 {
		t.Errorf("greeted = %d, want 5", funnel.Greeted)
	}
	if funnel.Applied != 4 {
		t.Errorf("applied = %d, want 4", funnel.Applied)
	}
	if funnel.Interviewing != 2 || funnel.Offer != 1 {
		t.Errorf("interviewing/offer = %d/%d, want 2/1", funnel.Interviewing, funnel.Offer)
	}
	if funnel.GreetRate <= 0 || funnel.OfferRate <= 0 {
		t.Errorf("unexpected rates: %+v", funnel)
	}

	// 「仅浏览」是独立字段，不能等于 Total（否则漏斗首段永远是岗位库总数）
	if funnel.Viewed != 1 {
		t.Errorf("viewed = %d, want 1", funnel.Viewed)
	}
	// 转化率分母排除「不合适」，否则标一个 ignored 就会把所有比率拉低
	if funnel.Considered != 7 {
		t.Errorf("considered = %d, want 7", funnel.Considered)
	}
	if want := 5.0 / 7.0; math.Abs(funnel.GreetRate-want) > 1e-9 {
		t.Errorf("greetRate = %v, want %v", funnel.GreetRate, want)
	}
}

func TestUpsertJobKeepsProgress(t *testing.T) {
	st := openTestStore(t)
	now := time.Now().UnixMilli()
	if err := st.UpsertJob(Job{ID: "j1", Title: "原始标题"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateJobStage("j1", StageApplied, now); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateJobNote("j1", "HR 微信 xxx"); err != nil {
		t.Fatal(err)
	}
	if err := st.SetJobPinned("j1", true); err != nil {
		t.Fatal(err)
	}

	// 扩展再次上报同一岗位（不带进度字段）
	if err := st.UpsertJob(Job{ID: "j1", Title: "新标题", Description: "新 JD"}); err != nil {
		t.Fatalf("re-upsert: %v", err)
	}
	job, err := st.GetJob("j1")
	if err != nil || job == nil {
		t.Fatalf("get job: %v", err)
	}
	if job.Stage != StageApplied {
		t.Errorf("stage = %q, want %q", job.Stage, StageApplied)
	}
	if job.Note != "HR 微信 xxx" {
		t.Errorf("note = %q, want preserved", job.Note)
	}
	if !job.Pinned {
		t.Error("pinned should be preserved")
	}
	if job.Title != "新标题" {
		t.Errorf("title = %q, want 新标题", job.Title)
	}
}

func TestSaveJobGreetingOnlyKeepsMatchFields(t *testing.T) {
	st := openTemp(t)
	if err := st.UpsertJob(Job{ID: "g1", Title: "C++ 客户端", FirstSeen: 1, LastSeen: 1}); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveJobGreeting("g1", "low", []string{"C++"}, []string{"Java"}, "旧招呼", 1000); err != nil {
		t.Fatal(err)
	}

	// 评估失败时只写正文
	if err := st.SaveJobGreetingOnly("g1", "新招呼", 2000); err != nil {
		t.Fatal(err)
	}

	job, err := st.GetJob("g1")
	if err != nil || job == nil {
		t.Fatalf("get job: %v", err)
	}
	if job.MatchLevel != "low" {
		t.Errorf("match level = %q, want low (不应被覆盖)", job.MatchLevel)
	}
	if len(job.MatchGaps) != 1 || job.MatchGaps[0] != "C++" {
		t.Errorf("match gaps = %v, want [C++]", job.MatchGaps)
	}
	if job.LastGreeting != "新招呼" {
		t.Errorf("greeting = %q, want 新招呼", job.LastGreeting)
	}
	if job.GreetingUpdatedAt != 2000 {
		t.Errorf("greeting updated at = %d, want 2000", job.GreetingUpdatedAt)
	}
}
