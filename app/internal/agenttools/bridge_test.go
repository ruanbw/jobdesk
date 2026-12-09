package agenttools

import (
	"encoding/json"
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
