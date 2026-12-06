import type { DocSection, EntryItem, FieldItem } from './parse'
import { isLabelLine } from './parse'

interface SectionBodyProps {
  section: DocSection
}

function BulletList({ bullets }: { bullets: string[] }) {
  if (bullets.length === 0) return null
  return (
    <ul className="flex flex-col gap-1">
      {bullets.map((bullet, idx) => {
        if (isLabelLine(bullet)) {
          return (
            <li
              key={`${idx}-${bullet}`}
              className="mt-1 text-[12px] font-medium tracking-wide text-muted first:mt-0"
            >
              {bullet}
            </li>
          )
        }
        return (
          <li key={`${idx}-${bullet}`} className="flex gap-2">
            <span aria-hidden="true" className="mt-[0.62em] h-[3px] w-[3px] shrink-0 rounded-full bg-muted/70" />
            <span className="min-w-0 flex-1 text-pretty break-words">{bullet}</span>
          </li>
        )
      })}
    </ul>
  )
}

function EntryBlock({ entry }: { entry: EntryItem }) {
  const hasHeader = Boolean(entry.title || entry.subtitle || entry.period)
  return (
    <div className="flex flex-col gap-1.5">
      {hasHeader && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {entry.title && <span className="text-[14.5px] font-semibold text-body">{entry.title}</span>}
            {entry.subtitle && <span className="text-[13px] text-body2">{entry.subtitle}</span>}
          </div>
          {entry.period && (
            <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-muted">{entry.period}</span>
          )}
        </div>
      )}
      <BulletList bullets={entry.bullets} />
    </div>
  )
}

function FieldList({ fields }: { fields: FieldItem[] }) {
  if (fields.length === 0) return null
  return (
    <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1">
      {fields.map((field, idx) => (
        <div key={`${idx}-${field.label}-${field.value}`} className="col-span-2 grid grid-cols-subgrid items-baseline gap-x-4">
          <dt className="text-[12.5px] text-muted">{field.label || '—'}</dt>
          <dd className="min-w-0 break-words text-[13.5px] text-body">{field.value || '—'}</dd>
        </div>
      ))}
    </dl>
  )
}

function TagList({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null
  return (
    <ul className="flex flex-wrap gap-1.5">
      {tags.map((tag) => (
        <li key={tag} className="rounded-lg bg-surface2/80 px-2 py-0.5 text-[12.5px] text-body2">
          {tag}
        </li>
      ))}
    </ul>
  )
}

function Paragraphs({ text }: { text: string }) {
  // BOSS 采集会把多条要点拍平成「…,• 下一条」，这里把行内项目符号恢复成独立行
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/([，,；;。])\s*(?=[•·▪▸►◆●])/g, '$1\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return null
  return (
    <div className="flex flex-col gap-1.5">
      {lines.map((line, idx) => {
        const bulleted = /^[•·▪▸►◆●\-*–—]\s*/.test(line) || /^\d{1,2}\s*[.、)）]\s*/.test(line)
        const content = bulleted
          ? line.replace(/^[•·▪▸►◆●\-*–—]\s*/, '').replace(/^\d{1,2}\s*[.、)）]\s*/, '')
          : line
        if (isLabelLine(content)) {
          return (
            <p key={idx} className="mt-1 text-[12px] font-medium tracking-wide text-muted first:mt-0">
              {content}
            </p>
          )
        }
        if (!bulleted) {
          return (
            <p key={idx} className="whitespace-pre-wrap break-words text-pretty">
              {content}
            </p>
          )
        }
        return (
          <div key={idx} className="flex gap-2">
            <span aria-hidden="true" className="mt-[0.62em] h-[3px] w-[3px] shrink-0 rounded-full bg-muted/70" />
            <span className="min-w-0 flex-1 break-words text-pretty">{content}</span>
          </div>
        )
      })}
    </div>
  )
}

/** 版本详情里的分区正文（应用内卡片风格）。打印/导出用的纸面排版在 paper.tsx。 */
export default function SectionBody({ section }: SectionBodyProps) {
  return (
    <div className="text-[13.5px] leading-[1.75] text-body">
      {section.kind === 'fields' && <FieldList fields={section.fields} />}
      {section.kind === 'entries' && (
        <div className="flex flex-col gap-4">
          {section.entries.map((entry, idx) => (
            <EntryBlock key={entry.id || `${idx}-${entry.title}-${entry.period}`} entry={entry} />
          ))}
        </div>
      )}
      {section.kind === 'tags' && <TagList tags={section.tags} />}
      {section.kind === 'text' && <Paragraphs text={section.text} />}
    </div>
  )
}
