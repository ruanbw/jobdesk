package resume

import (
	"bytes"
	"strings"
	"testing"

	"jobdesk/internal/store"
)

func sampleDoc() store.TemplateDoc {
	return store.TemplateDoc{
		Name:  "张三",
		Phone: "13800000000",
		Email: "zhangsan@example.com",
		Label: "全栈工程师",
		Sections: []store.TemplateSection{
			{
				Key: "expect", Label: "求职期望", Kind: store.TemplateKindFields,
				Fields: []store.TemplateField{
					{Label: "岗位", Value: "前端开发工程师"},
					{Label: "城市", Value: "深圳"},
				},
			},
			{
				Key: "work", Label: "工作经历", Kind: store.TemplateKindEntries,
				Entries: []store.TemplateEntry{{
					Title:    "某某科技有限公司",
					Subtitle: "前端开发工程师",
					Period:   "2023.10 - 2025.04",
					Bullets:  []string{"负责内部系统的前后端功能迭代与维护。", "逆向参数生成逻辑，提高数据爬取效率 400%。"},
				}},
			},
			{Key: "skills", Label: "专业技能", Kind: store.TemplateKindTags, Tags: []string{"Vue 3", "TypeScript", "Spring Boot"}},
			{Key: "summary", Label: "自我评价", Kind: store.TemplateKindText, Text: "前端：熟练 Vue 3 / Nuxt 4 生态。\n后端：Java（Spring Boot 3、MySQL、Redis）。"},
		},
	}
}

func TestExportPDFProducesPDF(t *testing.T) {
	raw, err := ExportPDF(sampleDoc())
	if err != nil {
		t.Fatalf("ExportPDF: %v", err)
	}
	if len(raw) < 10_000 {
		t.Fatalf("PDF 体积异常小：%d 字节", len(raw))
	}
	if !bytes.HasPrefix(raw, []byte("%PDF-")) {
		t.Fatalf("期望 PDF 文件头，got %q", raw[:8])
	}
}

func TestExportPDFRejectsEmptyDoc(t *testing.T) {
	if _, err := ExportPDF(store.TemplateDoc{}); err == nil {
		t.Fatal("空文档应返回错误")
	}
}

// 7 套内置模板都要能出 PDF，且正文可被取文函数读回（覆盖 boxed / bar / stacked 等全部分支）。
func TestExportPDFWithStyleRendersEveryBuiltinTemplate(t *testing.T) {
	for _, tpl := range store.BuiltinTemplates() {
		t.Run(tpl.Key, func(t *testing.T) {
			raw, err := ExportPDFWithStyle(sampleDoc(), tpl.Style)
			if err != nil {
				t.Fatalf("ExportPDFWithStyle: %v", err)
			}
			if len(raw) < 10_000 {
				t.Fatalf("PDF 体积异常小：%d 字节", len(raw))
			}
			if !bytes.HasPrefix(raw, []byte("%PDF-")) {
				t.Fatalf("期望 PDF 文件头，got %q", raw[:8])
			}

			text, err := extractPDFText(raw)
			if err != nil {
				t.Fatalf("取文失败: %v", err)
			}
			for _, want := range []string{"张三", "工作经历", "某某科技有限公司", "Vue 3"} {
				if !strings.Contains(text, want) {
					t.Errorf("PDF 正文缺少 %q:\n%s", want, text)
				}
			}
		})
	}
}

func TestExportPDFWithStyleNormalizesInvalidStyle(t *testing.T) {
	raw, err := ExportPDFWithStyle(sampleDoc(), store.TemplateStyle{FontSize: 99, TextColor: "nope"})
	if err != nil {
		t.Fatalf("非法样式不应导致导出失败: %v", err)
	}
	if !bytes.HasPrefix(raw, []byte("%PDF-")) {
		t.Fatalf("期望 PDF 文件头，got %q", raw[:8])
	}
}

func TestDocToResumeKeepsStructure(t *testing.T) {
	doc := sampleDoc()
	resume := DocToResume(doc)
	if resume.Name != "张三" || resume.Source != "manual" {
		t.Fatalf("基础字段丢失: %+v", resume)
	}
	if resume.Doc == nil || len(resume.Doc.Sections) != len(doc.Sections) {
		t.Fatalf("结构化内容未保留: %+v", resume.Doc)
	}
	if len(resume.Sections) != len(doc.Sections) {
		t.Fatalf("分区数量不一致: %d", len(resume.Sections))
	}
	if got := resume.Sections[0].Text; got != "岗位：前端开发工程师\n城市：深圳" {
		t.Fatalf("字段分区拍平结果异常: %q", got)
	}
	if !bytes.Contains([]byte(resume.Text), []byte("某某科技有限公司")) {
		t.Fatalf("纯文本缺少经历标题: %q", resume.Text)
	}
}
