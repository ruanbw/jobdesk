/** 结构化分区渲染：求职期望 / 工作项目经历 / 技能标签 / 正文段落共用一套排版。 */
import type { DocSection, EntryItem, FieldItem } from './parse'
import { isLabelLine } from './parse'

interface SectionBodyProps {
  section: DocSection
  /** paper：A4 预览里更紧凑的排版；card：详情页卡片内的排版 */
  variant?: 'card' | 'paper'
}

function BulletList({ bullets, variant }: { bullets: string[]; variant: 'card' | 'paper' }) {
  if (bullets.length === 0) return null
  const dotClass = variant === 'paper' ? 'mt-[0.55em]' : 'mt-[0.62em]'
  return (
    <ul className={variant === 'paper' ? 'flex flex-col gap-[3px]' : 'flex flex-col gap-1'}>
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
            <span aria-hidden="true" className={`${dotClass} h-[3px] w-[3px] shrink-0 rounded-full bg-muted/70`} />
            <span className="min-w-0 flex-1 text-pretty break-words">{bullet}</span>
          </li>
        )
      })}
    </ul>
  )
}

function EntryBlock({ entry, variant }: { entry: EntryItem; variant: 'card' | 'paper' }) {
  const hasHeader = Boolean(entry.title || entry.subtitle || entry.period)
  return (
    <div className={variant === 'paper' ? 'flex flex-col gap-[3px]' : 'flex flex-col gap-1.5'}>
      {hasHeader && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {entry.title && (
              <span className={variant === 'paper' ? 'text-[13px] font-semibold text-body' : 'text-[14.5px] font-semibold text-body'}>
                {entry.title}
              </span>
            )}
            {entry.subtitle && (
              <span className={variant === 'paper' ? 'text-[12px] text-body2' : 'text-[13px] text-body2'}>{entry.subtitle}</span>
            )}
          </div>
          {entry.period && (
            <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-muted">{entry.period}</span>
          )}
        </div>
      )}
      <BulletList bullets={entry.bullets} variant={variant} />
    </div>
  )
}

function FieldList({ fields, variant }: { fields: FieldItem[]; variant: 'card' | 'paper' }) {
  if (fields.length === 0) return null
  return (
    <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1">
      {fields.map((field, idx) => (
        <div key={`${idx}-${field.label}-${field.value}`} className="col-span-2 grid grid-cols-subgrid items-baseline gap-x-4">
          <dt className={variant === 'paper' ? 'text-[11.5px] text-muted' : 'text-[12.5px] text-muted'}>
            {field.label || '—'}
          </dt>
          <dd className={`min-w-0 break-words ${variant === 'paper' ? 'text-[12px] text-body' : 'text-[13.5px] text-body'}`}>
            {field.value || '—'}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function TagList({ tags, variant }: { tags: string[]; variant: 'card' | 'paper' }) {
  if (tags.length === 0) return null
  return (
    <ul className="flex flex-wrap gap-1.5">
      {tags.map((tag) => (
        <li
          key={tag}
          className={
            variant === 'paper'
              ? 'rounded-md bg-surface2/70 px-1.5 py-[1px] text-[11.5px] text-body2'
              : 'rounded-lg bg-surface2/80 px-2 py-0.5 text-[12.5px] text-body2'
          }
        >
          {tag}
        </li>
      ))}
    </ul>
  )
}

function Paragraphs({ text, variant }: { text: string; variant: 'card' | 'paper' }) {
  // BOSS 采集会把多条要点拍平成「…,• 下一条」，这里把行内项目符号恢复成独立行
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/([，,；;。])\s*(?=[•·▪▸►◆●])/g, '$1\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return null
  return (
    <div className={variant === 'paper' ? 'flex flex-col gap-[3px]' : 'flex flex-col gap-1.5'}>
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

export default function SectionBody({ section, variant = 'card' }: SectionBodyProps) {
  const bodyClass =
    variant === 'paper'
      ? 'text-[12px] leading-[1.7] text-body'
      : 'text-[13.5px] leading-[1.75] text-body'

  return (
    <div className={bodyClass}>
      {section.kind === 'fields' && <FieldList fields={section.fields} variant={variant} />}
      {section.kind === 'entries' && (
        <div className={variant === 'paper' ? 'flex flex-col gap-3' : 'flex flex-col gap-4'}>
          {section.entries.map((entry, idx) => (
            <EntryBlock key={`${idx}-${entry.title}-${entry.period}`} entry={entry} variant={variant} />
          ))}
        </div>
      )}
      {section.kind === 'tags' && <TagList tags={section.tags} variant={variant} />}
      {section.kind === 'text' && <Paragraphs text={section.text} variant={variant} />}
    </div>
  )
}
