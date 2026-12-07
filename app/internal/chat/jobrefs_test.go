package chat

import (
	"strings"
	"testing"

	"jobdesk/internal/appcfg"
)

func TestPrepareJobRefsWithoutStore(t *testing.T) {
	root := t.TempDir()
	svc := &Service{paths: appcfg.Paths{Conversations: root}}

	notes, err := svc.prepareJobRefs("s1", []JobRef{
		{ID: "job-1", Title: "Go 后端"},
		{ID: "job-1", Title: "重复的引用"},
		{ID: "", Title: "空 ID"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(notes) != 1 {
		t.Fatalf("同一岗位应只保留一条说明，得到 %v", notes)
	}
	if !strings.Contains(notes[0], "找不到") || !strings.Contains(notes[0], "Go 后端") {
		t.Errorf("未命中本地库时应提示 JD 不可用: %v", notes[0])
	}

	if notes, err := svc.prepareJobRefs("s1", nil); err != nil || notes != nil {
		t.Errorf("空引用应返回空结果: %v %v", notes, err)
	}
}
