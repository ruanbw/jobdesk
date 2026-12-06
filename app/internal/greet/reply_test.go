package greet

import (
	"context"
	"strings"
	"testing"

	"bossapp/internal/store"
)

func TestBuildReplyPromptAllScenarios(t *testing.T) {
	cases := []struct {
		scenario   string
		wantNorm   string
		wantPrompt string
	}{
		{"", ScenarioAuto, "智能续聊"},
		{"unknown", ScenarioAuto, "智能续聊"},
		{ScenarioAuto, ScenarioAuto, "智能续聊"},
		{ScenarioSalary, ScenarioSalary, "谈薪资预期"},
		{ScenarioLeaving, ScenarioLeaving, "解释离职原因/空窗期"},
		{ScenarioInterview, ScenarioInterview, "约面试时间/确认细节"},
		{ScenarioFollowup, ScenarioFollowup, "发完简历后跟进/破冰催回复"},
	}

	baseReq := ReplyRequest{
		Job: store.Job{
			ID:          "job-1",
			Title:       "高级 Go 后端工程师",
			Company:     "示例科技",
			Salary:      "25-35K",
			Meta:        []string{"上海", "5年以上"},
			Tags:        []string{"双休", "弹性打卡"},
			Description: "负责高并发微服务设计与稳定性建设。",
		},
		Messages: []ChatTurn{
			{Role: "hr", Text: "你好，方便发一份最新简历吗？"},
			{Role: "me", Text: "已发送，请查收。"},
			{Role: "hr", Text: "方便聊一下目前的薪资预期吗？"},
		},
		Hint: "期望 28-32K，周三下午方便面试",
	}

	for _, tc := range cases {
		if got := NormalizeScenario(tc.scenario); got != tc.wantNorm {
			t.Errorf("NormalizeScenario(%q) = %q, want %q", tc.scenario, got, tc.wantNorm)
		}

		req := baseReq
		req.Scenario = tc.scenario
		system, user := BuildReplyPrompt(req, "【工作经历】\n负责核心网关与 Go 微服务开发")

		if !strings.Contains(system, `"strategy"`) || !strings.Contains(system, `"replies"`) {
			t.Errorf("system prompt 应约束 JSON 输出格式: %s", system)
		}
		if !strings.Contains(system, "第一人称") || !strings.Contains(system, "绝不编造") {
			t.Errorf("system prompt 缺少角色或诚实约束: %s", system)
		}

		for _, want := range []string{
			tc.wantPrompt,
			"高级 Go 后端工程师",
			"示例科技",
			"25-35K",
			"核心网关",
			"HR：你好，方便发一份最新简历吗？",
			"我：已发送，请查收。",
			"期望 28-32K，周三下午方便面试",
		} {
			if !strings.Contains(user, want) {
				t.Errorf("scenario=%q user prompt 缺少 %q:\n%s", tc.scenario, want, user)
			}
		}
	}
}

func TestParseReplyResultJSONAndFences(t *testing.T) {
	raw := "以下是给你的建议：\n```json\n" +
		`{"strategy":"先确认薪资区间再给弹性范围","replies":["「您好，我这边期望在 28-32K 左右，具体也可以结合岗位定级聊。」","回复2：目前看薪资范围在 28-32K，如果团队和业务合适都有商量空间。","回复2：目前看薪资范围在 28-32K，如果团队和业务合适都有商量空间。","第三条：方便的话可以先沟通下岗位定级和薪资结构，我这边预期大概在 30K 上下。","第四条应被截断"]}` +
		"\n```\n希望有帮助！"

	got, err := parseReplyResult(raw)
	if err != nil {
		t.Fatalf("parseReplyResult failed: %v", err)
	}
	if got.Strategy != "先确认薪资区间再给弹性范围" {
		t.Errorf("strategy = %q", got.Strategy)
	}
	if len(got.Replies) != 3 {
		t.Fatalf("期望去重并截断为 3 条回复，实际 %d 条: %#v", len(got.Replies), got.Replies)
	}
	if strings.HasPrefix(got.Replies[0], "「") || strings.HasPrefix(got.Replies[1], "回复2：") {
		t.Errorf("未正确清理包裹符或编号前缀: %#v", got.Replies)
	}
}

func TestParseReplyResultFallback(t *testing.T) {
	raw := "沟通策略：简短确认时间，同时主动询问面试形式。\n" +
		"1. 周三下午两点到五点我都方便，请问是线上视频还是现场面试？\n" +
		"2. 好的，我周三和周四下午都有空，您看哪个时间更方便安排？\n"

	got, err := parseReplyResult(raw)
	if err != nil {
		t.Fatalf("fallback parse failed: %v", err)
	}
	if got.Strategy != "简短确认时间，同时主动询问面试形式。" {
		t.Errorf("strategy = %q", got.Strategy)
	}
	if len(got.Replies) != 2 {
		t.Fatalf("期望 2 条候选回复，得到 %d: %#v", len(got.Replies), got.Replies)
	}
	if !strings.HasPrefix(got.Replies[0], "周三下午") {
		t.Errorf("第 1 条未去掉编号前缀: %q", got.Replies[0])
	}

	if _, err := parseReplyResult("   \n  "); err == nil {
		t.Error("空白输出应返回错误")
	}
}

func TestEnrichJobFromStore(t *testing.T) {
	st, _ := newProviderStore(t)

	err := st.UpsertJob(store.Job{
		ID:          "abc123",
		Title:       "后端研发工程师",
		Salary:      "30-45K",
		Company:     "星辰科技",
		Meta:        []string{"北京", "3-5年"},
		Tags:        []string{"年终奖"},
		Description: "负责分布式存储系统设计与性能调优。",
		URL:         "https://www.zhipin.com/job_detail/abc123.html",
	})
	if err != nil {
		t.Fatalf("seed job: %v", err)
	}

	enriched := enrichJob(st, store.Job{
		ID:    "abc123",
		Title: "页面抓取到的标题",
	})
	if enriched.Title != "页面抓取到的标题" {
		t.Errorf("不应覆盖请求里已有的 Title，得到 %q", enriched.Title)
	}
	if enriched.Description != "负责分布式存储系统设计与性能调优。" {
		t.Errorf("应从 store 补全 Description，得到 %q", enriched.Description)
	}
	if enriched.Company != "星辰科技" || enriched.Salary != "30-45K" {
		t.Errorf("应补全 Company 与 Salary，得到 %+v", enriched)
	}
}

func TestGenerateReplyValidationAndProviderErrors(t *testing.T) {
	st, providers := newProviderStore(t)

	// 1. 空消息校验
	_, err := GenerateReply(context.Background(), st, providers, ReplyRequest{
		Job:      store.Job{Title: "后端"},
		Messages: []ChatTurn{{Role: "hr", Text: "   "}},
		Scenario: ScenarioAuto,
	})
	if err == nil || !strings.Contains(err.Error(), "聊天记录") {
		t.Fatalf("空消息应报错，得到: %v", err)
	}

	validReq := ReplyRequest{
		Job:      store.Job{Title: "后端"},
		Messages: []ChatTurn{{Role: "hr", Text: "方便发份简历吗？"}},
		Scenario: ScenarioAuto,
	}

	// 2. 无模型平台
	_, err = GenerateReply(context.Background(), st, providers, validReq)
	if err == nil || !strings.Contains(err.Error(), "模型") {
		t.Fatalf("无模型平台时应提示配置模型，得到: %v", err)
	}

	// 3. 平台未选默认模型
	if _, err := providers.UpsertProvider(store.Provider{
		Name:    "未选默认模型",
		Kind:    "openai",
		BaseURL: "https://example.test/v1",
	}); err != nil {
		t.Fatalf("seed provider: %v", err)
	}
	if _, err := GenerateReply(context.Background(), st, providers, validReq); err == nil {
		t.Fatal("未选默认模型时应报错")
	}

	// 4. 默认模型不是对话模型
	if _, err := providers.UpsertProvider(store.Provider{
		Name:         "非对话模型",
		Kind:         "openai",
		BaseURL:      "https://example.test/v1",
		DefaultModel: "dall-e-3",
	}); err != nil {
		t.Fatalf("seed image provider: %v", err)
	}
	_, err = GenerateReply(context.Background(), st, providers, validReq)
	if err == nil || !strings.Contains(err.Error(), "不是对话模型") {
		t.Fatalf("非对话模型应报错，得到: %v", err)
	}
}
