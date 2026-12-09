package chat

import "testing"

func newBusyTestService() *Service {
	return &Service{busy: map[string]bool{}}
}

func TestNoteEventTracksBusy(t *testing.T) {
	s := newBusyTestService()

	if s.Busy() {
		t.Fatal("没有会话时不该是忙")
	}

	s.noteEvent("a", "agent_start")
	if !s.Busy() {
		t.Fatal("agent_start 之后应当是忙")
	}

	// 中间事件不改状态（流式输出期间重启会切断回复）
	for _, typ := range []string{"message_update", "tool_execution_start", "turn_end"} {
		s.noteEvent("a", typ)
		if !s.Busy() {
			t.Fatalf("%s 期间不该变成空闲", typ)
		}
	}

	s.noteEvent("a", "agent_end")
	if s.Busy() {
		t.Fatal("agent_end 之后应当是空闲")
	}
}

func TestBusyIsPerConversation(t *testing.T) {
	s := newBusyTestService()

	s.noteEvent("a", "agent_start")
	s.noteEvent("b", "agent_start")
	s.noteEvent("a", "agent_end")
	if !s.Busy() {
		t.Fatal("b 还在跑，整体应当是忙")
	}
	s.noteEvent("b", "agent_end")
	if s.Busy() {
		t.Fatal("都结束了应当空闲")
	}
}

// 压缩（compaction）期间也算忙：手动压缩不走 agent_start，此前 Busy() 恒假，
// 自动更新路径会在压缩中途误判空闲并重启杀进程。
func TestCompactionKeepsBusy(t *testing.T) {
	s := newBusyTestService()

	s.noteEvent("a", "compaction_start")
	if !s.Busy() {
		t.Fatal("compaction_start 之后应当是忙")
	}
	s.noteEvent("a", "compaction_end")
	if s.Busy() {
		t.Fatal("compaction_end 之后应当空闲")
	}

	// 生成中途的自动压缩结束不能把整轮生成的忙标记清掉
	s.noteEvent("a", "agent_start")
	s.noteEvent("a", "compaction_start")
	s.noteEvent("a", "compaction_end")
	if !s.Busy() {
		t.Fatal("压缩结束但生成未完，仍应当是忙")
	}
	s.noteEvent("a", "agent_end")
	if s.Busy() {
		t.Fatal("agent_end 之后应当空闲")
	}
}

func TestSetBusyFalseOnUnknownIsNoop(t *testing.T) {
	s := newBusyTestService()
	s.setBusy("不存在的会话", false)
	if s.Busy() {
		t.Fatal("清除不存在的会话不该把状态弄成忙")
	}
}
