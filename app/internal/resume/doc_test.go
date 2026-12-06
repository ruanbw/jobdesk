package resume

import "testing"

func TestDocToResumeKeepsItemIDs(t *testing.T) {
	doc := sampleDoc()
	doc.Sections[0].Fields[0].ID = "f7"
	doc.Sections[1].Entries[0].ID = "e3"

	resume := DocToResume(doc)
	if resume.Doc == nil {
		t.Fatal("DocToResume 未保留结构化 Doc")
	}
	if got := resume.Doc.Sections[0].Fields[0].ID; got != "f7" {
		t.Fatalf("字段 id 丢失: %q", got)
	}
	if got := resume.Doc.Sections[1].Entries[0].ID; got != "e3" {
		t.Fatalf("条目 id 丢失: %q", got)
	}
	// 没有 id 的历史内容在拷贝时也要补上
	if got := resume.Doc.Sections[0].Fields[1].ID; got != "f1" {
		t.Fatalf("缺失 id 未补: %q", got)
	}
	if got := resume.Doc.Sections[0].Fields[0].ID; got != "f7" {
		t.Fatalf("已有 id 被重新编号: %q", got)
	}
}
