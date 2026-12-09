package greet

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"jobdesk/internal/appcfg"
	"jobdesk/internal/store"
)

func TestBuildIncludesJobAndResume(t *testing.T) {
	system, user := Build(Brief{
		Title:       "高级 Go 工程师",
		Company:     "示例科技",
		Meta:        []string{"北京", "5-10年", "本科"},
		Tags:        []string{"五险一金"},
		Description: "负责后端服务设计与性能优化，要求熟悉 Go 与 SQLite。",
	}, "【工作经历】\n2019-2024 某厂，用 Go 写了订单系统")

	if !strings.Contains(system, "120 字") {
		t.Errorf("system prompt 应包含字数约束: %s", system)
	}
	for _, want := range []string{"高级 Go 工程师", "示例科技", "北京", "五险一金", "SQLite", "订单系统"} {
		if !strings.Contains(user, want) {
			t.Errorf("user prompt 缺 %q:\n%s", want, user)
		}
	}
}

func TestBuildHandlesEmptyResume(t *testing.T) {
	_, user := Build(Brief{Title: "后端"}, "")
	if !strings.Contains(user, "简历为空") {
		t.Errorf("空简历应有兜底说明: %s", user)
	}
}

func TestNormalizeStripsWrapper(t *testing.T) {
	cases := map[string]string{
		"「您好，我看到贵司在招 Go 工程师。」":   "您好，我看到贵司在招 Go 工程师。",
		"打招呼语：您好，我做过三年交易系统。":     "您好，我做过三年交易系统。",
		"第一行\n\n第二行  ":           "第一行 第二行",
		"  \"您好，方便聊一下团队规模吗？\"  ": "您好，方便聊一下团队规模吗？",
	}
	for input, want := range cases {
		if got := Normalize(input); got != want {
			t.Errorf("Normalize(%q) = %q, want %q", input, got, want)
		}
	}
}

func newProviderStore(t *testing.T) (*store.Store, *appcfg.ProviderStore) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { st.Close() })

	paths := appcfg.Paths{
		Root:      t.TempDir(),
		Providers: filepath.Join(t.TempDir(), "providers.json"),
		Settings:  filepath.Join(t.TempDir(), "settings.json"),
	}
	return st, appcfg.NewProviderStore(paths)
}

func TestGenerateWithoutProvider(t *testing.T) {
	st, providers := newProviderStore(t)

	_, err := Generate(context.Background(), st, providers, Brief{Title: "后端"})
	if err == nil || !strings.Contains(err.Error(), "模型") {
		t.Fatalf("没有平台时应提示去配置模型，得到: %v", err)
	}
}

func TestGenerateProviderWithoutDefaultModel(t *testing.T) {
	st, providers := newProviderStore(t)

	if _, err := providers.UpsertProvider(store.Provider{Name: "没选模型", Kind: "openai", BaseURL: "https://example.test/v1"}); err != nil {
		t.Fatalf("seed provider: %v", err)
	}

	if _, err := Generate(context.Background(), st, providers, Brief{Title: "后端"}); err == nil {
		t.Fatal("没选默认模型应报错")
	}
}

func TestResumeAsTextKeepsEverySection(t *testing.T) {
	long := strings.Repeat("负责交易系统重构与性能优化。", 300)
	resume := &store.Resume{
		Name: "张三",
		Sections: []store.Section{
			{Key: "work", Label: "工作经历", Text: long},
			{Key: "project", Label: "项目经历", Text: long},
			{Key: "skills", Label: "专业技能", Text: "Go、SQLite、Redis、Kubernetes"},
			{Key: "summary", Label: "自我评价", Text: "十年后端，偏性能与稳定性。"},
		},
	}

	text := resumeAsText(resume)
	for _, want := range []string{"【工作经历】", "【项目经历】", "【专业技能】", "【自我评价】", "十年后端"} {
		if !strings.Contains(text, want) {
			t.Errorf("缺少 %q（长分区把后面的挤掉了）:\n%s", want, text[:200])
		}
	}
	if len([]rune(text)) > resumeTotalLimit+50 {
		t.Errorf("总长超限: %d", len([]rune(text)))
	}
}

func TestPromptForLowMatch(t *testing.T) {
	job := Brief{Title: "C++ 桌面客户端工程师", Description: "要求 5 年 C++/Qt 经验，熟悉多线程与内存管理"}
	assessment := Assessment{Level: "low", Gaps: []string{"C++", "Qt"}, Transferable: []string{"性能优化"}}

	system, user := promptFor(assessment, job, "【工作经历】\nJava/Vue 全栈，做过网关与性能优化")

	if system != LowMatchSystem {
		t.Error("低匹配应切换到诚实自荐 prompt")
	}
	if strings.Contains(system, "挑与岗位要求最贴近的两三个点") {
		t.Error("低匹配不该沿用「主打匹配点」的要求")
	}
	if !strings.Contains(user, "不要假装具备") || !strings.Contains(user, "C++") {
		t.Errorf("差距没有写进输入: %s", user)
	}
}

func TestPromptForHighMatchKeepsDefault(t *testing.T) {
	system, _ := promptFor(Assessment{Level: "high"}, Brief{Title: "Go 工程师"}, "简历")
	if system != System {
		t.Error("高/中匹配应使用默认 prompt")
	}
}

func TestParseAssessmentToleratesFences(t *testing.T) {
	raw := "```json\n{\"level\":\"low\",\"gaps\":[\"C++\"],\"transferable\":[\"并发\"]}\n```"
	assessment, err := parseAssessment(raw)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if assessment.Level != "low" || len(assessment.Gaps) != 1 || assessment.Gaps[0] != "C++" {
		t.Errorf("解析结果不对: %+v", assessment)
	}
}

func TestParseAssessmentRejectsUnknownLevel(t *testing.T) {
	// 未知等级不能静默改成 medium 落库（会覆盖真实评估）：按解析失败报错
	if _, err := parseAssessment(`{"level":"unknown","gaps":["x"]}`); err == nil {
		t.Error("未知档位应报错，不得伪造 medium")
	}
	// 大小写/空格规整后合法的等级应通过
	assessment, err := parseAssessment(`{"level":" High ","gaps":[],"transferable":[]}`)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if assessment.Level != "high" {
		t.Errorf("等级应被规整为小写，得到 %q", assessment.Level)
	}

	if _, err := parseAssessment("模型什么都没说"); err == nil {
		t.Error("没有 JSON 时应报错")
	}
}

func TestFindAssertionsFlagsClaims(t *testing.T) {
	gaps := []string{"无 C++ 开发经验", "无 Qt 框架使用经验", "无 DirectShow 或 Windows 客户端经验"}

	honest := "您好，应聘C++客户端开发岗。我是Java/Vue技术栈，无C++和Qt经验。做过FFmpeg转码。"
	if got := FindAssertions(honest, gaps); len(got) != 0 {
		t.Errorf("诚实表述被误判: %v", got)
	}

	honest2 := "没有 C++ 经验，但做过 FFmpeg 多档转码，想转底层方向。"
	if got := FindAssertions(honest2, gaps); len(got) != 0 {
		t.Errorf("否定表述被误判: %v", got)
	}

	lying := "我熟悉 C++ 和 Qt，负责过 Windows 客户端，做过 DirectShow 音视频处理。"
	got := FindAssertions(lying, gaps)
	for _, want := range []string{"C++", "Qt", "DirectShow"} {
		found := false
		for _, item := range got {
			if item == want {
				found = true
			}
		}
		if !found {
			t.Errorf("没抓到 %q，得到 %v", want, got)
		}
	}

	if got := FindAssertions("精通C++，了解Qt", gaps); len(got) != 2 {
		t.Errorf("期望抓到 2 个，得到 %v", got)
	}

	boundaryGaps := []string{"无 Go 开发经验", "无 Qt 框架经验"}
	if got := FindAssertions("我熟悉 MongoDB 和 MQTT 协议开发", boundaryGaps); len(got) != 0 {
		t.Errorf("子串误判: %v", got)
	}
}

// 「精通 C++17」这类带版本数字的写法不能因词尾后跟数字被整条跳过（此前防编造在 C/C++ 岗位上失效）。
func TestFindAssertionsVersionSuffix(t *testing.T) {
	gaps := []string{"无 C++ 开发经验", "无 C# 开发经验"}
	if got := FindAssertions("我精通 C++17 与 C#13 开发", gaps); len(got) != 2 {
		t.Fatalf("C++17/C#13 应被抓到，得到 %v", got)
	}
	// 同子句里说另一件事的动词不应跨实体误判：熟悉 Java、不是 C++ 是诚实表述
	if got := FindAssertions("我熟悉 Java，但不是 C++", gaps); len(got) != 0 {
		t.Fatalf("诚实否认不应被判编造：%v", got)
	}
}

// 截断的 JSON 输出逐行回退时，结构残片段不能当正文；并且不短路放大预算重试（回错误由上层重试）。
func TestFallbacksRejectJSONFragments(t *testing.T) {
	if _, err := parseReplyResult("{\"strategy\":\"推进\",\"replies\":[\"你好，我对这个岗位很感兴趣，"); err == nil {
		t.Fatal("截断 JSON 残片不应被当成候选回复成功返回")
	}
	variants, err := parseVariants("{\"variants\":[\"合格版本一正文内容\",", 3)
	if err == nil && len(variants) > 0 {
		for _, v := range variants {
			if strings.HasPrefix(v, "{") || strings.Contains(v, "\"variants\"") {
				t.Fatalf("JSON 残片不应成为版本正文：%q", v)
			}
		}
	}
}

// 超长正文按 MaxChars 截到句界；回复逐条 120 字、策略 60 字硬上限。
func TestClampCharsHardLimits(t *testing.T) {
	long := strings.Repeat("第一句话说明来意。", 30) // 每句 9 字，共 270 字
	got := clampChars(long, 100)
	if n := len([]rune(got)); n > 100 {
		t.Fatalf("截断后 %d 字超过上限", n)
	}
	if !strings.HasSuffix(got, "。") {
		t.Fatalf("应优先截在句界，得到 %q", got)
	}
	if got := clampChars("短句。", 100); got != "短句。" {
		t.Fatalf("未超限不应改动：%q", got)
	}

	replies := cleanReplies([]string{strings.Repeat("词", 200)})
	if len(replies) != 1 || len([]rune(replies[0])) > 120 {
		t.Fatalf("回复应钳到 120 字内：%v", replies)
	}
}

func TestEnforceRewritesOnce(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{
				"content": "我是 Java/Vue 技术栈，无 C++ 和 Qt 经验，做过 FFmpeg 转码。",
			}}},
		})
	}))
	defer server.Close()

	provider := &store.Provider{Kind: "openai", BaseURL: server.URL + "/v1", DefaultModel: "fake"}
	assessment := Assessment{Level: "low", Gaps: []string{"无 C++ 开发经验", "无 Qt 框架使用经验"}}

	text, violations, regenerated, err := enforce(
		"我熟悉 C++ 和 Qt，做过客户端开发。", assessment, provider, LowMatchSystem, "岗位+简历", context.Background())
	if err != nil {
		t.Fatalf("enforce: %v", err)
	}
	if calls != 1 {
		t.Errorf("应只重写一次（1 个请求），实际 %d 次", calls)
	}
	if !regenerated {
		t.Error("regenerated 应为 true")
	}
	if len(violations) != 0 {
		t.Errorf("重写后不应再有违规，得到 %v", violations)
	}
	if !strings.Contains(text, "无 C++ 和 Qt 经验") {
		t.Errorf("应采用重写后的文本: %q", text)
	}
}

func TestResolveGreetPrefsOptions(t *testing.T) {
	prefs := appcfg.GreetPrefs{
		Tone:            "story",
		MaxChars:        180,
		ExtraNote:       "可随时到岗，期望 Base 上海",
		CustomPrompt:    "尽量口语化",
		DefaultVariants: 3,
	}

	got := ResolveOptions(Options{}, prefs)
	if got.Tone != "story" || got.MaxChars != 180 || got.ExtraNote != prefs.ExtraNote ||
		got.CustomPrompt != prefs.CustomPrompt || got.Variants != 3 {
		t.Fatalf("fallback resolved = %+v", got)
	}

	overridden := ResolveOptions(Options{
		Tone:         "concise",
		MaxChars:     40, // clamp to 60
		ExtraNote:    "  已离职可立刻入职  ",
		CustomPrompt: " ",
		Variants:     9, // clamp to 3
	}, prefs)
	if overridden.Tone != "concise" || overridden.MaxChars != 60 ||
		overridden.ExtraNote != "已离职可立刻入职" ||
		overridden.CustomPrompt != "尽量口语化" || overridden.Variants != 3 {
		t.Fatalf("overridden resolved = %+v", overridden)
	}

	invalidTone := ResolveOptions(Options{Tone: "unknown", MaxChars: 999}, prefs)
	if invalidTone.Tone != "story" || invalidTone.MaxChars != 240 {
		t.Fatalf("invalid tone / upper clamp = %+v", invalidTone)
	}
}

func TestBuildGreetSystemPromptTonesAndNotes(t *testing.T) {
	toneMarkers := map[string]string{
		"professional": "专业克制",
		"enthusiastic": "积极主动",
		"concise":      "精炼短句",
		"story":        "项目成果导向",
	}

	for tone, marker := range toneMarkers {
		sys := BuildSystemPrompt(false, Options{
			Tone:         tone,
			MaxChars:     80,
			ExtraNote:    "期望 Base 上海，可随时到岗",
			CustomPrompt: "结尾问团队技术栈",
			Variants:     1,
		})
		if !strings.Contains(sys, "不超过 80 字") {
			t.Errorf("tone=%s: 缺少字数限制:\n%s", tone, sys)
		}
		if !strings.Contains(sys, marker) {
			t.Errorf("tone=%s: 缺少风格指令 %q:\n%s", tone, marker, sys)
		}
		if !strings.Contains(sys, "期望 Base 上海，可随时到岗") {
			t.Errorf("tone=%s: 缺少 ExtraNote:\n%s", tone, sys)
		}
		if !strings.Contains(sys, "结尾问团队技术栈") {
			t.Errorf("tone=%s: 缺少 CustomPrompt:\n%s", tone, sys)
		}
		if !strings.Contains(sys, "一律不许编造") {
			t.Errorf("tone=%s: 缺少防编造约束:\n%s", tone, sys)
		}
		if strings.Contains(sys, `"variants"`) {
			t.Errorf("tone=%s: 单版本不应包含 variants JSON 指令", tone)
		}
	}
}

func TestBuildGreetSystemPromptLowMatchAndVariants(t *testing.T) {
	job := Brief{Title: "C++ 客户端工程师", Description: "熟悉 C++/Qt"}
	assessment := Assessment{Level: "low", Gaps: []string{"无 C++ 经验", "无 Qt 经验"}}
	sys, user := promptForWithOptions(assessment, job, "【工作经历】Go 后端开发", Options{
		Tone:      "enthusiastic",
		MaxChars:  180,
		ExtraNote: "可接受转栈",
		Variants:  3,
	})

	for _, want := range []string{"不超过 180 字", "绝不编造", "积极主动", "可接受转栈", `"variants"`, "3 个不同切入角度"} {
		if !strings.Contains(sys, want) {
			t.Errorf("low-match multi-variant system 缺 %q:\n%s", want, sys)
		}
	}
	if !strings.Contains(user, "不要假装具备") || !strings.Contains(user, "无 C++ 经验") {
		t.Errorf("low-match user 应包含差距提示:\n%s", user)
	}
}

func TestParseVariantsJSONAndFallbacks(t *testing.T) {
	strict := `{"variants":["看到贵司 Go 后端岗，我有 4 年高并发经验。","此前主导订单重构将 P99 降了 60%，想了解贵司核心挑战。","关注到贵司在做金融交易系统，方便聊聊团队当前方向吗？"]}`
	got, err := parseVariants(strict, 3)
	if err != nil {
		t.Fatalf("strict json: %v", err)
	}
	if len(got) != 3 || !strings.Contains(got[0], "4 年高并发经验") || !strings.Contains(got[2], "金融交易系统") {
		t.Fatalf("unexpected strict variants: %#v", got)
	}

	fenced := "好的，以下是三个角度：\n```json\n{\"variants\":[\"版本1：「打招呼语：版本一正文。」\",\"版本一正文。\",\"版本2：版本二正文。\",\"版本3：版本三正文。\",\"版本4：超出上限\"]}\n```\n祝求职顺利！"
	got, err = parseVariants(fenced, 3)
	if err != nil {
		t.Fatalf("fenced json: %v", err)
	}
	if len(got) != 3 || got[0] != "版本一正文。" || got[1] != "版本二正文。" || got[2] != "版本三正文。" {
		t.Fatalf("unexpected fenced variants: %#v", got)
	}

	bareArr := `["角度1（技术栈）：技术栈切入内容。","角度2（成果）：成果切入内容。"]`
	got, err = parseVariants(bareArr, 3)
	if err != nil {
		t.Fatalf("bare array: %v", err)
	}
	if len(got) != 2 || got[0] != "技术栈切入内容。" || got[1] != "成果切入内容。" {
		t.Fatalf("unexpected array variants: %#v", got)
	}

	lines := "1. 第一条打招呼语。\n2. 第二条打招呼语。\n3. 第三条打招呼语。"
	got, err = parseVariants(lines, 2)
	if err != nil {
		t.Fatalf("fallback lines: %v", err)
	}
	if len(got) != 2 || got[0] != "第一条打招呼语。" || got[1] != "第二条打招呼语。" {
		t.Fatalf("unexpected fallback variants: %#v", got)
	}

	if _, err := parseVariants("   ", 3); err == nil {
		t.Fatal("empty raw should fail")
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestGenerateGreetPersistsMatchAndGreeting(t *testing.T) {
	st, providers := newProviderStore(t)

	callNum := 0
	origTransport := http.DefaultTransport
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		callNum++
		var content string
		switch callNum {
		case 1:
			content = `{"level":"high","gaps":["缺 K8s 经验"],"transferable":["高并发治理","性能调优"]}`
		case 2:
			content = "看到贵司在招 Go 架构师，我有 5 年高并发与性能调优实战经验，方便聊聊团队当前核心挑战吗？"
		case 3:
			content = `{"variants":["版本一：我有 5 年高并发架构经验，想了解贵司核心方向。","版本二：此前主导系统 P99 降幅 60%，方便聊聊技术难点吗？"]}`
		default:
			content = "默认回复"
		}
		payload, _ := json.Marshal(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{"content": content}}},
		})
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{"application/json"}},
			Body:       io.NopCloser(strings.NewReader(string(payload))),
			Request:    r,
		}, nil
	})
	t.Cleanup(func() { http.DefaultTransport = origTransport })

	if _, err := providers.UpsertProvider(store.Provider{
		Name:         "Mock",
		Kind:         "openai",
		BaseURL:      "http://mock.local/v1",
		APIKey:       "sk-test",
		Models:       []string{"mock-chat"},
		DefaultModel: "mock-chat",
	}); err != nil {
		t.Fatalf("seed provider: %v", err)
	}
	if err := st.SaveResume(store.Resume{
		Name:     "张三",
		Text:     "5 年 Go 后端高并发架构经验",
		SyncedAt: 1000,
	}); err != nil {
		t.Fatalf("save resume: %v", err)
	}
	if err := st.UpsertJob(store.Job{
		ID:          "persist-job-1",
		Title:       "Go 架构师",
		Company:     "测试科技",
		Description: "负责高并发分布式网关研发",
		FirstSeen:   1000,
		LastSeen:    1000,
	}); err != nil {
		t.Fatalf("upsert job: %v", err)
	}

	brief := Brief{
		JobID:       "persist-job-1",
		Title:       "Go 架构师",
		Company:     "测试科技",
		Description: "负责高并发分布式网关研发",
	}

	res, err := GenerateWithOptions(context.Background(), st, providers, brief, Options{Variants: 1})
	if err != nil {
		t.Fatalf("GenerateWithOptions single: %v", err)
	}
	if res.Assessment.Level != "high" || !strings.Contains(res.Text, "Go 架构师") {
		t.Fatalf("unexpected single result: %+v", res)
	}

	saved, err := st.GetJob("persist-job-1")
	if err != nil || saved == nil {
		t.Fatalf("GetJob after single: %+v, err=%v", saved, err)
	}
	if saved.MatchLevel != "high" || len(saved.MatchGaps) != 1 || saved.MatchGaps[0] != "缺 K8s 经验" ||
		len(saved.MatchTransferable) != 2 || saved.LastGreeting != res.Text || saved.GreetingUpdatedAt <= 0 {
		t.Fatalf("job not persisted properly after single generate: %+v", saved)
	}

	resMulti, err := GenerateWithOptions(context.Background(), st, providers, brief, Options{Variants: 2})
	if err != nil {
		t.Fatalf("GenerateWithOptions multi: %v", err)
	}
	if len(resMulti.Variants) != 2 {
		t.Fatalf("expected 2 variants, got %+v", resMulti.Variants)
	}
	saved2, err := st.GetJob("persist-job-1")
	if err != nil || saved2 == nil {
		t.Fatalf("GetJob after multi: %+v, err=%v", saved2, err)
	}
	if saved2.LastGreeting != resMulti.Variants[0] || saved2.MatchLevel != "high" {
		t.Fatalf("job not persisted properly after multi generate: %+v", saved2)
	}
}

func TestFindAssertionsScopesNegationToClause(t *testing.T) {
	gaps := []string{"无 C++ 开发经验", "无 Qt 框架使用经验"}

	cases := []struct {
		name string
		text string
		want []string
	}{
		{
			// 句首的「没有」不能跨逗号把后半句的 Qt 一起否掉
			name: "混排否定与自荐",
			text: "我虽然没有 C++ 经验，但熟悉 Qt 开发",
			want: []string{"Qt"},
		},
		{
			// 前半句的「做过」不能泄漏到后半句，把「只是了解」判成违规
			name: "断言词不跨子句泄漏",
			text: "我做过 3 年 Java，C++ 只是了解",
			want: []string{"C++"},
		},
		{
			name: "两句都否定",
			text: "没有 C++ 经验，也没有 Qt 经验。",
			want: nil,
		},
		{
			name: "明确否定词",
			text: "我不熟悉 C++，也没接触过 Qt。",
			want: nil,
		},
		{
			name: "同一子句内混合",
			text: "无 C++ 经验但熟悉 Qt。",
			want: []string{"Qt"},
		},
	}

	for _, tc := range cases {
		got := FindAssertions(tc.text, gaps)
		if len(got) != len(tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
			continue
		}
		for i := range tc.want {
			if got[i] != tc.want[i] {
				t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
				break
			}
		}
	}
}

func TestAssessKeyIsolatesJobAndPrompt(t *testing.T) {
	provider := &store.Provider{Kind: "openai", BaseURL: "https://a.example/v1", DefaultModel: "m1"}
	same := Brief{JobID: "j1", Title: "后端开发工程师", Description: "负责服务端"}
	otherJob := Brief{JobID: "j2", Title: "后端开发工程师", Description: "负责服务端"}

	if assessKey(provider, same, "prompt", 1) == assessKey(provider, otherJob, "prompt", 1) {
		t.Error("同名但不同岗位不应共用评估缓存")
	}

	// JD 补全后（前 200 字相同、后面不同）也必须换 key
	base := Brief{JobID: "j1", Title: "后端", Description: strings.Repeat("甲", 220) + "A"}
	extended := Brief{JobID: "j1", Title: "后端", Description: strings.Repeat("甲", 220) + "B"}
	_, userA := Build(base, "")
	_, userB := Build(extended, "")
	if assessKey(provider, base, userA, 1) == assessKey(provider, extended, userB, 1) {
		t.Error("JD 正文变化后不应命中旧评估缓存")
	}

	// 换平台（同 model id、不同 base URL）不能串味
	moved := &store.Provider{Kind: "openai", BaseURL: "https://b.example/v1", DefaultModel: "m1"}
	if assessKey(provider, same, "prompt", 1) == assessKey(moved, same, "prompt", 1) {
		t.Error("不同 base URL 不应共用评估缓存")
	}

	// 简历更新后换 key
	if assessKey(provider, same, "prompt", 1) == assessKey(provider, same, "prompt", 2) {
		t.Error("简历戳变化后不应命中旧评估缓存")
	}
}
