package store

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestSaveAndListTemplates(t *testing.T) {
	st := openTestStore(t)

	created, err := st.SaveResumeTemplate(ResumeTemplate{
		Title: "前端通用",
		Doc: TemplateDoc{
			Name: "张三",
			Sections: []TemplateSection{{
				Key: "work", Label: "工作经历", Kind: TemplateKindEntries,
				Entries: []TemplateEntry{{Title: "某公司", Period: "2023-2025", Bullets: []string{"做了些事"}}},
			}},
		},
	})
	if err != nil {
		t.Fatalf("SaveResumeTemplate: %v", err)
	}
	if created.ID == 0 || created.Title != "前端通用" || created.CreatedAt == 0 {
		t.Fatalf("落库结果异常: %+v", created)
	}

	updated, err := st.SaveResumeTemplate(ResumeTemplate{ID: created.ID, Title: "前端通用 v2", Doc: created.Doc})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if updated.ID != created.ID || updated.Title != "前端通用 v2" {
		t.Fatalf("更新结果异常: %+v", updated)
	}

	list, err := st.ListResumeTemplates()
	if err != nil {
		t.Fatalf("ListResumeTemplates: %v", err)
	}
	if len(list) != 1 || list[0].Doc.Sections[0].Entries[0].Title != "某公司" {
		t.Fatalf("列表内容异常: %+v", list)
	}

	if err := st.DeleteResumeTemplate(created.ID); err != nil {
		t.Fatalf("DeleteResumeTemplate: %v", err)
	}
	list, err = st.ListResumeTemplates()
	if err != nil {
		t.Fatalf("ListResumeTemplates: %v", err)
	}
	if len(list) != 0 {
		t.Fatalf("删除后仍有模板: %+v", list)
	}
}

func TestSaveResumeWithDocRoundTrip(t *testing.T) {
	st := openTestStore(t)
	saved, err := st.SaveResumeWithID(Resume{
		Name:     "李四",
		Sections: []Section{{Key: "work", Label: "工作经历", Text: "某公司"}},
		Doc: &TemplateDoc{
			Name:     "李四",
			Sections: []TemplateSection{{Key: "work", Label: "工作经历", Kind: TemplateKindText, Text: "某公司"}},
		},
	})
	if err != nil {
		t.Fatalf("SaveResumeWithID: %v", err)
	}
	if saved.Doc == nil || saved.Doc.Name != "李四" {
		t.Fatalf("Doc 未持久化: %+v", saved.Doc)
	}

	latest, err := st.LatestResume()
	if err != nil || latest == nil {
		t.Fatalf("LatestResume: %v", err)
	}
	if latest.Doc == nil || len(latest.Doc.Sections) != 1 || latest.Doc.Sections[0].Text != "某公司" {
		t.Fatalf("Doc 未读回: %+v", latest.Doc)
	}
}

func TestNormalizeAssignsIDsToLegacyFieldsAndEntries(t *testing.T) {
	doc := TemplateDoc{
		Sections: []TemplateSection{
			{
				Key: "expect", Label: "求职期望", Kind: TemplateKindFields,
				Fields: []TemplateField{{Label: "岗位", Value: "前端"}, {Label: "城市", Value: "深圳"}},
			},
			{
				Key: "work", Label: "工作经历", Kind: TemplateKindEntries,
				Entries: []TemplateEntry{{Title: "某公司"}, {Title: "另一家"}},
			},
		},
	}
	doc.Normalize()

	if got := doc.Sections[0].Fields[0].ID; got != "f1" {
		t.Fatalf("第一个字段 id = %q，期望 f1", got)
	}
	if got := doc.Sections[0].Fields[1].ID; got != "f2" {
		t.Fatalf("第二个字段 id = %q，期望 f2", got)
	}
	if got := doc.Sections[1].Entries[0].ID; got != "e1" {
		t.Fatalf("第一个条目 id = %q，期望 e1", got)
	}
	if got := doc.Sections[1].Entries[1].ID; got != "e2" {
		t.Fatalf("第二个条目 id = %q，期望 e2", got)
	}
}

func TestNormalizeKeepsExistingIDs(t *testing.T) {
	doc := TemplateDoc{
		Sections: []TemplateSection{{
			Key: "expect", Label: "求职期望", Kind: TemplateKindFields,
			Fields: []TemplateField{
				{ID: "f7", Label: "岗位", Value: "前端"},
				{Label: "城市", Value: "深圳"},
				{ID: "f2", Label: "薪资", Value: "20K"},
			},
		}},
	}
	doc.Normalize()

	fields := doc.Sections[0].Fields
	if len(fields) != 3 {
		t.Fatalf("字段数 = %d，期望 3", len(fields))
	}
	if fields[0].ID != "f7" || fields[2].ID != "f2" {
		t.Fatalf("已有 id 被改动: %+v", fields)
	}
	// 缺失的那一项只能拿分区内最小空号，不能重排或重编号其它项
	if fields[1].ID != "f1" {
		t.Fatalf("缺失 id 补成 %q，期望 f1", fields[1].ID)
	}
}

func TestNormalizeReplacesDuplicateIDs(t *testing.T) {
	doc := TemplateDoc{
		Sections: []TemplateSection{{
			Key: "work", Label: "工作经历", Kind: TemplateKindEntries,
			Entries: []TemplateEntry{{ID: "e1", Title: "某公司"}, {ID: "e1", Title: "另一家"}},
		}},
	}
	doc.Normalize()

	entries := doc.Sections[0].Entries
	if entries[0].ID != "e1" {
		t.Fatalf("首个条目 id 被改动: %q", entries[0].ID)
	}
	if entries[1].ID == "e1" || entries[1].ID == "" {
		t.Fatalf("重复 id 未替换: %+v", entries)
	}
}

func TestNormalizeIDAssignmentIsIdempotent(t *testing.T) {
	doc := TemplateDoc{
		Sections: []TemplateSection{
			{
				Key: "expect", Label: "求职期望", Kind: TemplateKindFields,
				Fields: []TemplateField{{Label: "岗位", Value: "前端"}, {ID: "f9", Label: "城市", Value: "深圳"}},
			},
			{
				Key: "work", Label: "工作经历", Kind: TemplateKindEntries,
				Entries: []TemplateEntry{{Title: "某公司"}, {ID: "e4", Title: "另一家"}},
			},
		},
	}
	doc.Normalize()
	first := snapshotIDs(doc)
	doc.Normalize()
	second := snapshotIDs(doc)
	doc.Normalize()
	third := snapshotIDs(doc)

	if first != second || second != third {
		t.Fatalf("Normalize 不幂等:\n first  = %s\n second = %s\n third  = %s", first, second, third)
	}
	if first != "fields:[f1 f9] entries:[] fields:[] entries:[e1 e4]" {
		t.Fatalf("id 分配结果异常: %s", first)
	}
}

func snapshotIDs(doc TemplateDoc) string {
	var b strings.Builder
	for _, sec := range doc.Sections {
		fieldIDs := make([]string, 0, len(sec.Fields))
		for _, f := range sec.Fields {
			fieldIDs = append(fieldIDs, f.ID)
		}
		entryIDs := make([]string, 0, len(sec.Entries))
		for _, e := range sec.Entries {
			entryIDs = append(entryIDs, e.ID)
		}
		fmt.Fprintf(&b, "fields:%v entries:%v ", fieldIDs, entryIDs)
	}
	return strings.TrimSpace(b.String())
}

func TestLegacyJSONWithoutIDsIsFilledOnSave(t *testing.T) {
	st := openTestStore(t)

	// 历史模板 JSON 里没有 id 字段
	legacy := `{"name":"王五","sections":[{"key":"expect","label":"求职期望","kind":"fields",` +
		`"fields":[{"label":"岗位","value":"前端"},{"label":"城市","value":"杭州"}]},` +
		`{"key":"work","label":"工作经历","kind":"entries",` +
		`"entries":[{"title":"某公司","period":"2021-2023","bullets":["做了些事"]}]}]}`
	var doc TemplateDoc
	if err := json.Unmarshal([]byte(legacy), &doc); err != nil {
		t.Fatalf("旧 JSON 解析失败: %v", err)
	}
	doc.Normalize()
	if doc.Sections[0].Fields[0].ID != "f1" || doc.Sections[0].Fields[1].ID != "f2" {
		t.Fatalf("旧字段未补 id: %+v", doc.Sections[0].Fields)
	}
	if doc.Sections[1].Entries[0].ID != "e1" {
		t.Fatalf("旧条目未补 id: %+v", doc.Sections[1].Entries)
	}

	saved, err := st.SaveResumeTemplate(ResumeTemplate{Title: "旧模板", Doc: doc})
	if err != nil {
		t.Fatalf("SaveResumeTemplate: %v", err)
	}
	if saved.Doc.Sections[0].Fields[0].ID != "f1" || saved.Doc.Sections[1].Entries[0].ID != "e1" {
		t.Fatalf("保存后 id 未落库: %+v", saved.Doc.Sections)
	}

	raw, err := json.Marshal(saved.Doc)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	if !strings.Contains(string(raw), `"id":"f1"`) {
		t.Fatalf("序列化结果缺少 id: %s", raw)
	}
}
