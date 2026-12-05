package greet

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"bossapp/internal/appcfg"
	"bossapp/internal/store"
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

func TestParseAssessmentFallsBackToMedium(t *testing.T) {
	assessment, err := parseAssessment(`{"level":"unknown","gaps":["x"]}`)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if assessment.Level != "medium" {
		t.Errorf("未知档位应退化成 medium，得到 %q", assessment.Level)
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

	// 词边界校验：Go 不应误匹配 MongoDB，Qt 不应误匹配 MQTT
	boundaryGaps := []string{"无 Go 开发经验", "无 Qt 框架经验"}
	if got := FindAssertions("我熟悉 MongoDB 和 MQTT 协议开发", boundaryGaps); len(got) != 0 {
		t.Errorf("子串误判: %v", got)
	}
}

func TestEnforceRewritesOnce(t *testing.T) {
	// enforce 只负责「重写那一发」，所以服务端收到的就是改写请求，直接返回诚实版本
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
