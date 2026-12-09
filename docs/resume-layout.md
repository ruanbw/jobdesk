# 简历模板：双栏 / 多页版式拖拽 · 规划

> 结论先行：**二期走路线 A（保留 maroto，`TemplateDoc` 加 `layout`，导出按 layout 分流 + 自写测量/分页规划）**。
> 一期只做单列 + 分区/条目拖拽（不碰 Go），模型里预留 `layout` 但不生效。
> 另外两处前提要纠正：`app/internal/resume/pdf.go` 是 PDF **取文器**（`extractPDFText` / `parsePDFObjects` / CMap），没有写 PDF 的能力；Reactive Resume 现在的预览也不是「同一套 React 组件树」，而是直接预览生成出来的 PDF。

## 一、maroto v2.4.4 能力核对（本地 `~/go/pkg/mod/github.com/johnfercher/maroto/v2@v2.4.4/` 源码）

| 能力 | 结论 | 源码依据 |
|---|---|---|
| 左右两栏、两栏各自流式排 | **不能** | `maroto.go: addRow` 只在 **row 之间**换页：`rowHeight+currentHeight+footerHeight > cell.Height` 就 `fillPageToAddNew()` 并把整行放到下一页，**行永不拆分**；`row.go: getBiggestCol` 行高 = 两列较高者；`col.go: GetHeight` 取组件高度的 **max（不是 sum）**，`Render` 里所有组件共用同一个 `cell.Y` |
| 指定「第 N 页从某个分区开始」 | **只能强制换页** | `AddPages(page.New())` 触发 `fillPageToAddNew()`；`FitlnCurrentPage(h)` 只能判断「h 还放得下吗」。没有「分区不跨页 / 标题不孤行」原语，也无法直接寻址第 N 页（页数只能由换页累积出来） |
| 自定义页脚 / 页码 | **可以** | `RegisterFooter(rows...)` 每页重复；`config.Builder.WithPageNumber(props.PageNumber{Pattern: "{current} / {total}", Place: props.Bottom})`（`pkg/props/page.go`） |
| 中文字体 | **可以，已在用** | `WithCustomFonts` + `fontrepository.AddUTF8FontFromBytes`，`export.go` 已内嵌 NotoSansSC Regular/Bold |

补充（扩展点）：`core.Component` 是公开接口，可以自写一个「stack 组件」包住 `[]core.Row`——`Render` 里复制 cell、逐个 `row.Render` 后手动推进 `cell.Y`，`GetHeight` 返回行高之和。**不 fork maroto 就能在 col 内堆叠行**；但分页仍要自己算（`Maroto` 接口不暴露 provider，外部量不了行高）。

顺带发现（源码推断，建议一期肉眼确认一次）：`internal/providers/gofpdf/text.go: getLinesBreakingLineWithDash` 在每次软换行末尾追加 `"-"`，而 `export.go` 正文/条目/字段全用 `breakline.DashStrategy` → 中文长句折行后行尾会带连字符。打开一份现网导出的 PDF 看行尾即可验证。

## 二、开源参照：它们为什么能「拖完即导出」

1. **Reactive Resume**：`packages/pdf` 的模板是 React 组件，经自定义 reconciler 转成 Forme 文档，浏览器与服务器都用 Forme 的 WASM 排版；编辑器预览和下载都调 `@reactive-resume/pdf/browser` —— **预览就是那份 PDF**（PDF.js 画布），只有一套引擎。见 `docs/contributing/architecture.mdx`「PDF rendering」节。
2. **simple-power-resume**：dnd-kit 排序 + 只有 `SingleColumnTemplate`，`src/utils/exportPdf.ts` 就是 `window.print()`，打印的正是预览 DOM。单栏 + 纯 CSS 分页，所以不存在两套引擎对不上的问题。
3. 共同点：一致性来自「**只有一个排版引擎**」，不是来自两边努力对齐。

## 三、候选路线

### A. 保留 maroto，`TemplateDoc` 加 `layout`，导出用 col 实现（推荐）
- 实现：`Layout{Mode, SidebarWidth, SidebarSide, Sidebar[]}` 把分区切成「主栏 / 侧栏」两条流；新增测量器（按 NotoSansSC advance width + 9.2pt 折行估算每个分区/条目的高度）→ 规划「每页两列各放哪些块」→ 每页输出一个满高 row，row 内两个 col，col 内放自写 stack 组件。单列 = 现有逻辑不动。
- 改动文件：`app/internal/store/template.go`（Layout + Normalize）、`app/internal/resume/export.go`（主循环分流）、新增 `app/internal/resume/layout.go`、`measure.go`、`app/frontend/src/resume/DocView.tsx`、`ResumeEditor.tsx`、`parse.ts`、重生成 `app/frontend/bindings/**`。
- 预览/PDF 一致：**不天然一致**（React 预览 vs Go 排版），需共用一套行高/字号/间距常量 + 视觉回归截图。
- 工作量：一期单列拖拽 3–5 人日；二期双栏 8–12 人日（主要花在测量与分页规划）。
- 风险：估算行高与 gofpdf 实际换行有偏差 → 分页错位、内容溢出页脚；侧栏放不下时的降级规则要定义；两栏底部不齐观感差。
- 数据影响：`layout` 缺省 = 单列，零迁移；版本 diff 与打招呼语走 `Sections`/`Resume.Text`（`app/internal/resume/doc.go` 注释即写明「Sections 供版本对比 / 打招呼语上下文使用」），只要不改 sections 顺序就不受影响。

### B. PDF 生成搬到前端（Go 只存数据）
- B1 `@react-pdf/renderer`：模板写成 react-pdf 组件树，支持 `wrap` / `break` 分页与 `Font.register` 中文 TTF；预览直接渲染 PDF（PDF.js 画布）。
  B2 `window.print()` / WKWebView `createPDF`：打印的就是预览 DOM，最省事但只有系统打印对话框。
- 改动文件：新增 `app/frontend/src/resume/pdf/*`、`DocView.tsx`/`paper.tsx` 改为共享 primitives、`ResumePage.tsx`（导出改前端 Blob + 保存）、`app/dataservice` 去掉 `ExportResumePDF`、删 `app/internal/resume/export.go`、`package.json` 加依赖、`public/fonts/` 放字体子集。
- 一致：B1 **天然一致**（同一引擎出 PDF，预览即 PDF）；B2 天然一致（打印 DOM），但分页交给浏览器 CSS。
- 工作量：B1 6–10 人日；B2 2–3 人日。
- 风险：B1 引入第二套渲染 DSL，HTML 预览若保留就等于又开一套引擎；中文渲染性能有已知问题（react-pdf #3231）；字体资产体积。B2 在 Wails 上 `window.print()` 直到 2025-12 才进 runtime（wails #4290，2026-11 的 v3.1.0 已含），且仍是打印对话框，拿不到 PDF 字节、文件名靠 `document.title`；`createPDF` 需自写 cgo 桥。
- 数据影响：无（layout 只在展示层），但桌面端从此不能在没有 webview 的场景导出。

### C. 用 `app/internal/resume/pdf.go` 自写布局引擎
- 前提不成立：该文件是 PDF 解析/取文（`extractPDFText`、`parsePDFObjects`、`decodePDFStream`、`scoreExtractedText`），**没有任何写对象/画字/嵌字体的代码**。选 C 等于「从零写 PDF 写入器 + 排版引擎」。
- 实现：`x/image/font/sfnt` 量字宽 → 行盒与分页 → 自己写内容流（`Tj`/`TJ`）、嵌入 TTF 子集、生成 `ToUnicode` CMap；双栏只是两个游标。
- 改动文件：新增 `app/internal/resume/{layout.go, pdfwrite.go, fontsubset.go}`，替换 `export.go`；`pdf.go` 保留（建议改名 `pdfread.go`）。
- 一致：不天然一致（仍是两套引擎），但可做到与预览同一套盒模型规则。
- 工作量：15–25 人日。
- 风险：最高。字体子集化、ToUnicode、CJK 断行、阅读器兼容性全要自己扛，还要保证 ATS 能取到文本。

## 四、Schema 草案（向后兼容）

```go
// app/internal/store/template.go
type TemplateLayout struct {
    Mode            string   `json:"mode"`            // "" | "single" | "twoColumn"；空视为单列
    SidebarSide     string   `json:"sidebarSide"`     // "" | "left" | "right"；空视为 right
    SidebarWidth    int      `json:"sidebarWidth"`    // 24 格制；0 视为 8
    Sidebar         []string `json:"sidebar"`         // 侧栏分区 key；缺省 = 全部在主栏
    PageBreakBefore []string `json:"pageBreakBefore"` // 可选：强制另起一页的分区 key
}

type TemplateDoc struct {
    Name     string          `json:"name"`
    Phone    string          `json:"phone"`
    Email    string          `json:"email"`
    Label    string          `json:"label"`
    Sections []TemplateSection `json:"sections"`
    Layout   *TemplateLayout `json:"layout,omitempty"` // 指针 + omitempty：未启用时序列化结果与旧版完全一致
}

// Normalize 里只做防御，不落默认值：Mode 非法 → 置 ""；SidebarWidth 越界 → 0；Sidebar 里
// 不存在的 key 直接丢弃。EffectiveLayout() 返回单列默认，供导出/预览使用。
```
兼容规则：旧 JSON 无 `layout` → nil → 单列；旧版 app 读到新 JSON 会丢弃未知字段（`json.Unmarshal` 行为），不报错；`resume_templates.doc` 无需迁移。

## 五、分期建议

- **一期是否预留 `layout`：建议预留，但只到「类型 + Normalize 防御 + `EffectiveLayout()`」这一层**。好处：二期不用改表结构、不用二次迁移，bindings 一次生成到位，侧栏归属可以先只存在于数据里。坏处：一期就产生 schema/绑定变更，且「写了不生效」的字段容易被后续 AI 生成或手工 JSON 污染；成本约 0.5 人日，回滚就是删一个结构体。
- **一期不做的**：不建侧栏 UI、不写默认 `Sidebar` 数组、不碰 `export.go`。拖拽用已装的 `@dnd-kit/core`/`sortable`（`app/frontend/package.json` 已有），无需新依赖。
- **必须二期一起改的**：`export.go` 主循环 + 测量器 + 预览两栏容器 + 跨列拖拽（分区归属）+ 降级规则（侧栏溢出、空分区、单条经历跨页）+ PDF 视觉回归测试。
- 现状提醒：A4 分页预览 `app/frontend/src/resume/paper.tsx` 已随一期落地。边距与字号已统一走 `TemplateStyle`（`store/style.go` 的常量供 `export.go` 与 `paper.tsx` 共用），但间距系数（sectionGap 等的缩放）与页面尺寸仍两处手写（`store/style.go` ↔ `frontend/src/resume/style.ts`、`paper.tsx` 的 PAGE ↔ `pagesize.A4`）。路线 A 的「两套引擎」问题真实存在：版式改动要同时改两边，并加一组「预览页数 vs 导出页数」对拍。二期开工前应把剩余常量也抽成共享来源。

## 六、风险与待确认

1. 行高估算精度（A 的核心风险）：中文折行、`VerticalPadding`、`Top/Bottom` 都要与 gofpdf 一致；建议先写 20 条样例的「估算 vs 实际页数」对拍测试。
2. 行尾连字符（见第一节）若确认为缺陷，应在二期前修掉，否则双栏下更明显。
3. Reactive Resume 的结论只适用于当前 main；若团队记忆来自 v3/v4（当时用 `@react-pdf/renderer`），两者不是一回事。
4. Wails 的 `Print()` 是否在 v3.1.0 中逐行确认过：**未确认**（依据是 #4290 关闭说明 + changelog，未读本地 wails 源码）。

## 七、证据

- maroto 源码：`~/go/pkg/mod/github.com/johnfercher/maroto/v2@v2.4.4/`（`maroto.go`、`pkg/components/row/row.go`、`pkg/components/col/col.go`、`pkg/core/core.go`、`pkg/props/page.go`、`pkg/config/builder.go`、`internal/providers/gofpdf/text.go`）；对应 GitHub：https://github.com/johnfercher/maroto/tree/v2.4.4
- 版本：`app/go.mod` → `github.com/johnfercher/maroto/v2 v2.4.4`
- 现有导出实现：`app/internal/resume/export.go`（A4、16/14mm 边距、9.2pt、24 格、NotoSansSC）
- PDF 取文器：`app/internal/resume/pdf.go`（`extractPDFText` / `parsePDFObjects` / `extractPDFTextFallbacks`）
- 文本派生（版本 diff / 打招呼语）：`app/internal/resume/doc.go`（`DocToResume` / `SectionText` / `DocToPlainText`）
- 模型：`app/internal/store/template.go`、`app/frontend/bindings/jobdesk/internal/store/models.ts`
- 预览与编辑器：`app/frontend/src/resume/DocView.tsx`、`SectionBody.tsx`、`ResumeEditor.tsx`、`app/frontend/src/ResumePage.tsx`
- Reactive Resume 架构：https://github.com/reactive-resume/reactive-resume/blob/main/docs/contributing/architecture.mdx
- simple-power-resume：https://github.com/aoda-zhang/simple-power-resume（`src/utils/exportPdf.ts` = `window.print()`；只有 `SingleColumnTemplate`）
- Wails 打印：https://github.com/wailsapp/wails/issues/4290
- react-pdf 分页/字体：https://react-pdf.org/docs/v4/advanced/page-wrapping 、https://react-pdf.org/docs/v4/fonts ；中文性能 https://github.com/diegomura/react-pdf/issues/3231
