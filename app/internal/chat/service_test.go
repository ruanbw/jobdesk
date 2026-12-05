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

// 端到端：真实 bun + pi 子进程 + 真实模型端点。
// 需要 BOSS_CHAT_BASE / BOSS_CHAT_MODEL，否则跳过（CI 里不跑）。
func TestChatRoundTrip(t *testing.T) {
	base := os.Getenv("BOSS_CHAT_BASE")
	model := os.Getenv("BOSS_CHAT_MODEL")
	if base == "" || model == "" {
		t.Skip("set BOSS_CHAT_BASE / BOSS_CHAT_MODEL to run")
	}

	runtimeDir, err := filepath.Abs("../../runtime")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(runtimeDir, "bun")); err != nil {
		t.Skip("bundled runtime missing (run scripts/fetch-runtime.sh)")
	}

	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	providerStore := newTestProviderStore(t)
	if _, err := providerStore.UpsertProvider(store.Provider{
		Name: "test", Kind: "openai", BaseURL: base, APIKey: "local",
		DefaultModel: model, Models: []string{model},
	}); err != nil {
		t.Fatal(err)
	}

	events := make(chan string, 500)
	svc := New(st, providerStore, runtimeDir, func(name string, payload any) {
		if name != "chat:event" {
			return
		}
		if record, ok := payload.(map[string]any); ok {
			events <- fmt.Sprint(record["type"])
		}
	})

	conversation, err := svc.CreateConversation("round trip")
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Send(conversation.ID, "用一句话回答：1+1 等于几？只给答案"); err != nil {
		t.Fatalf("send: %v", err)
	}

	deadline := time.After(150 * time.Second)
	for settled := false; !settled; {
		select {
		case event := <-events:
			if event == "agent_settled" {
				settled = true
			}
		case <-deadline:
			t.Fatal("等不到 agent_settled")
		}
	}

	raw, err := svc.History(conversation.ID)
	if err != nil {
		t.Fatalf("history: %v", err)
	}
	if !strings.Contains(string(raw), "2") {
		t.Errorf("回复里没有答案: %s", string(raw)[:min(400, len(raw))])
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
