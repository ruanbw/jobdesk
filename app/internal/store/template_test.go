package store

import "testing"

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
