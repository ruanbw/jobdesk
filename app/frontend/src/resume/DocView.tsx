/** A4 纸张样式的简历预览：编辑器右侧实时预览，与导出 PDF 的层级保持一致。 */
import type { ResumeDoc } from './parse'
import SectionBody from './SectionBody'

interface DocViewProps {
  doc: ResumeDoc
  className?: string
}

export default function DocView({ doc, className }: DocViewProps) {
  const meta = [doc.label, doc.phone, doc.email].filter((item) => item && item.trim())
  const sections = doc.sections.filter((section) => {
    switch (section.kind) {
      case 'fields':
        return section.fields.length > 0
      case 'entries':
        return section.entries.length > 0
      case 'tags':
        return section.tags.length > 0
      default:
        return section.text.trim() !== ''
    }
  })

  return (
    <div
      className={`mx-auto w-full max-w-[620px] rounded-[10px] bg-white px-10 py-9 text-[#1f2328] shadow-[0_1px_2px_rgba(16,24,40,0.08),0_12px_32px_-12px_rgba(16,24,40,0.28)] ${className ?? ''}`}
    >
      <header className="flex flex-col gap-1.5 border-b border-[#e5e7eb] pb-4">
        <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.01em]">
          {doc.name.trim() || '未填写姓名'}
        </h1>
        {meta.length > 0 && (
          <p className="text-[12.5px] text-[#6b7280]">{meta.join('   ·   ')}</p>
        )}
      </header>

      {sections.length === 0 ? (
        <p className="py-16 text-center text-[12.5px] text-[#9ca3af]">
          左侧填写内容后，这里会实时显示简历效果
        </p>
      ) : (
        <div className="flex flex-col gap-5 pt-1">
          {sections.map((section) => (
            <section key={section.key} className="flex flex-col gap-2">
              <div className="flex flex-col gap-1">
                <h2 className="text-[13px] font-semibold tracking-wide text-[#111827]">
                  {section.label.trim() || '未命名分区'}
                </h2>
                <span aria-hidden="true" className="h-px w-full bg-[#e5e7eb]" />
              </div>
              <SectionBody section={section} variant="paper" />
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
