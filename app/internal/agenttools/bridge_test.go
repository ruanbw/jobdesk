package agenttools

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"jobdesk/internal/store"
)

// 写类工具 fail-closed：调用方身份未知（工作区未注册）或不是绑定会话时一律拒绝，
// 此前 callerSession 为空直接放行，任何持令牌的本地调用方都能改/存设计稿。
func TestWriteToolsFailClosedForUnknownCaller(t *testing.T) {
	b := NewBridge(nil)
	dirA := t.TempDir()
	dirB := t.TempDir()
	b.BindWorkspace("sess-a", dirA)
	b.BindWorkspace("sess-b", dirB)
	style := store.ResolveStyle("preset:classic", nil)
	if err := b.BindDesign("sess-a", 1, "简历甲", "", "", style, false); err != nil {
		t.Fatalf("BindDesign: %v", err)
	}

	writeArgs := json.RawMessage(`{"accentColor":"#123456"}`)
	for _, tool := range []string{"resume_style_update", "resume_template_apply", "resume_design_save", "resume_template_save"} {
		args := writeArgs
		if tool == "resume_template_apply" {
			args = json.RawMessage(`{"templateId":"preset:teal"}`)
		}
		if tool == "resume_template_save" {
			args = json.RawMessage(`{"title":"x"}`)
		}
		// 未注册工作区（身份未知）
		if _, err := b.CallFromSession(tool, args, t.TempDir()); err == nil {
			t.Errorf("%s：未知调用方应被拒绝", tool)
		}
		// 已注册但不是绑定会话
		if _, err := b.CallFromSession(tool, args, dirB); err == nil {
			t.Errorf("%s：非绑定会话应被拒绝", tool)
		}
		// 空 sessionDir（旧 Call 入口）
		if _, err := b.Call(tool, args); err == nil {
			t.Errorf("%s：无会话身份应被拒绝", tool)
		}
	}

	// 绑定会话本人可以改样式（草稿级，不落库）
	if _, err := b.CallFromSession("resume_style_update", writeArgs, dirA); err != nil {
		t.Fatalf("绑定会话改样式应成功: %v", err)
	}
	got := b.activeDesign()
	if got == nil || got.Style.AccentColor != "#123456" {
		t.Fatalf("样式未应用到草稿：%+v", got)
	}
	// 读工具不受影响
	if _, err := b.CallFromSession("resume_style_get", json.RawMessage(`{}`), t.TempDir()); err != nil {
		t.Fatalf("读工具应可用: %v", err)
	}
}

// 落库确认门：design_save 工具调用只登记待确认（pending）不写库；
// 用户在前端凭一次性令牌确认后才落库，令牌用过即失效，取消同样消费令牌。
// 这挡的是 JD/附件提示注入：注入最多驱动到「发起请求」，无法替用户点确认。
func TestDesignSaveRequiresUserConfirmation(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "bridge.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.SaveResume(store.Resume{Name: "张三", Text: "简历"}); err != nil {
		t.Fatal(err)
	}
	resume, err := st.LatestResume()
	if err != nil || resume == nil {
		t.Fatalf("LatestResume: %v %v", resume, err)
	}

	b := NewBridge(st)
	dir := t.TempDir()
	b.BindWorkspace("sess-a", dir)
	var confirmPayload map[string]any
	b.SetEmitter(func(name string, payload any) {
		if name == EventDesignConfirm {
			confirmPayload = payload.(map[string]any)
		}
	})
	style := store.ResolveStyle("preset:teal", nil)
	if err := b.BindDesign("sess-a", resume.ID, "张三", "preset:teal", "青线", style, true); err != nil {
		t.Fatal(err)
	}

	result, err := b.CallFromSession("resume_design_save", json.RawMessage(`{}`), dir)
	if err != nil {
		t.Fatalf("发起保存应成功（进入待确认）: %v", err)
	}
	saveResult, ok := result.(designSaveResult)
	if !ok || !saveResult.Pending || saveResult.OK {
		t.Fatalf("应返回 pending 而非已保存：%+v", result)
	}
	// 尚未确认：库里模板归属不应被改动
	token, _ := confirmPayload["token"].(string)
	if token == "" {
		t.Fatalf("应发出带令牌的确认事件，payload=%v", confirmPayload)
	}
	if before, _ := st.LatestResume(); before != nil && before.TemplateID == "preset:teal" {
		t.Fatal("用户确认前不应落库")
	}
	if err := b.ConfirmPending("wrong-token"); err == nil {
		t.Fatal("错令牌应被拒绝")
	}
	if err := b.ConfirmPending(token); err != nil {
		t.Fatalf("确认应成功: %v", err)
	}
	if err := b.ConfirmPending(token); err == nil {
		t.Fatal("令牌一次性：第二次确认应被拒绝")
	}
	saved, err := st.LatestResume()
	if err != nil || saved == nil {
		t.Fatalf("LatestResume: %v", err)
	}
	if saved.TemplateID != "preset:teal" {
		t.Fatalf("确认后模板应落库为 preset:teal，实际 %q", saved.TemplateID)
	}
}

// 取消确认后令牌失效，模板不会被创建。
func TestTemplateSaveCancelConsumesToken(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "bridge2.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	b := NewBridge(st)
	dir := t.TempDir()
	b.BindWorkspace("sess-a", dir)
	var confirmPayload map[string]any
	b.SetEmitter(func(name string, payload any) {
		if name == EventDesignConfirm {
			confirmPayload = payload.(map[string]any)
		}
	})
	style := store.ResolveStyle("preset:classic", nil)
	if err := b.BindDesign("sess-a", 1, "", "", "", style, true); err != nil {
		t.Fatal(err)
	}

	result, err := b.CallFromSession("resume_template_save", json.RawMessage(`{"title":"注入模板"}`), dir)
	if err != nil {
		t.Fatalf("发起存模板应成功（待确认）: %v", err)
	}
	if r, ok := result.(templateSaveResult); !ok || !r.Pending {
		t.Fatalf("应返回 pending: %+v", result)
	}
	token, _ := confirmPayload["token"].(string)
	if err := b.CancelPending(token); err != nil {
		t.Fatalf("取消应成功: %v", err)
	}
	if err := b.ConfirmPending(token); err == nil {
		t.Fatal("取消后同一令牌不能再确认")
	}
	list, err := st.ListResumeTemplates()
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 0 {
		t.Fatalf("取消后不应创建任何模板，实际 %d 个", len(list))
	}
}

// 绑定切换期间的在途写操作不能落到新会话的草稿上（持锁复核活跃绑定）。
func TestWriteToolsRejectedAfterBindingSwitch(t *testing.T) {
	b := NewBridge(nil)
	dirA := t.TempDir()
	dirB := t.TempDir()
	b.BindWorkspace("sess-a", dirA)
	b.BindWorkspace("sess-b", dirB)
	style := store.ResolveStyle("preset:classic", nil)
	if err := b.BindDesign("sess-a", 1, "简历甲", "", "", style, false); err != nil {
		t.Fatal(err)
	}
	// 切到会话 B 的设计页（更新时间更晚，成为活跃绑定）
	if err := b.BindDesign("sess-b", 2, "简历乙", "", "", style, false); err != nil {
		t.Fatal(err)
	}
	if _, err := b.CallFromSession("resume_style_update", json.RawMessage(`{"accentColor":"#654321"}`), dirA); err == nil {
		t.Fatal("绑定切换后旧会话的写操作应被拒绝")
	}
	if _, err := b.CallFromSession("resume_style_update", json.RawMessage(`{"accentColor":"#654321"}`), dirB); err != nil {
		t.Fatalf("新绑定会话应可写: %v", err)
	}
}
