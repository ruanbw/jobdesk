import { useState, type KeyboardEvent, type ReactNode } from 'react'

import type { DocSection, EntryItem, FieldItem, ResumeDoc, SectionKind } from './parse'
import { SECTION_PRESETS, emptyEntry, emptySection } from './parse'
import DocView from './DocView'
import { Badge, Button, Card, Field, TextArea, TextInput, cn } from '../ui'
import { IconChevronDown, IconPlus, IconTrash, IconX } from '../ui/icons'

interface ResumeEditorProps {
  doc: ResumeDoc
  onChange: (next: ResumeDoc) => void
}

const KIND_LABEL: Record<SectionKind, string> = {
  fields: '求职期望',
  entries: '经历条目',
  tags: '技能标签',
  text: '正文',
}

const TAG_SEPARATOR_RE = /[，,、]/

function appendTags(tags: string[], incoming: string[]): string[] {
  const next = [...tags]
  for (const raw of incoming) {
    const tag = raw.trim()
    if (!tag || next.some((existing) => existing.toLowerCase() === tag.toLowerCase())) continue
    next.push(tag)
  }
  return next
}

function uniqueSectionKey(base: string, sections: DocSection[]): string {
  if (!sections.some((section) => section.key === base)) return base
  let suffix = 2
  while (sections.some((section) => section.key === `${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}

function MiniButton({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors',
        'hover:bg-surface2 hover:text-body disabled:pointer-events-none disabled:opacity-30',
        danger && 'hover:bg-danger-soft hover:text-danger',
      )}
    >
      {children}
    </button>
  )
}

function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-8 w-fit items-center gap-1.5 rounded-lg border border-dashed border-line px-2.5 text-[13px] text-muted transition-colors hover:border-line-strong hover:bg-surface2/60 hover:text-body"
    >
      <IconPlus size={13} />
      {children}
    </button>
  )
}

function KindBadge({ kind }: { kind: SectionKind }) {
  return (
    <Badge tone="neutral" className="shrink-0 px-2 text-[11.5px]">
      {KIND_LABEL[kind]}
    </Badge>
  )
}

interface SectionBodyProps {
  section: DocSection
  onChange: (next: DocSection) => void
}

function FieldsBody({ section, onChange }: SectionBodyProps) {
  const setField = (index: number, patch: Partial<FieldItem>) => {
    onChange({
      ...section,
      fields: section.fields.map((field, i) => (i === index ? { ...field, ...patch } : field)),
    })
  }

  return (
    <div className="flex flex-col gap-2">
      {section.fields.map((field, index) => (
        <div key={index} className="flex items-center gap-2">
          <TextInput
            className="w-[132px] shrink-0"
            value={field.label}
            placeholder="标签"
            aria-label="字段标签"
            onChange={(event) => setField(index, { label: event.target.value })}
          />
          <TextInput
            value={field.value}
            placeholder="内容"
            aria-label="字段内容"
            onChange={(event) => setField(index, { value: event.target.value })}
          />
          <MiniButton
            label="删除这一行"
            danger
            onClick={() => onChange({ ...section, fields: section.fields.filter((_, i) => i !== index) })}
          >
            <IconTrash size={14} />
          </MiniButton>
        </div>
      ))}
      <AddButton onClick={() => onChange({ ...section, fields: [...section.fields, { label: '', value: '' }] })}>
        添加一行
      </AddButton>
    </div>
  )
}

interface EntryEditorProps {
  entry: EntryItem
  index: number
  total: number
  onChange: (next: EntryItem) => void
  onMove: (delta: -1 | 1) => void
  onDelete: () => void
}

function EntryEditor({ entry, index, total, onChange, onMove, onDelete }: EntryEditorProps) {
  const set = (patch: Partial<EntryItem>) => onChange({ ...entry, ...patch })

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-canvas/50 p-3">
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
          <TextInput
            value={entry.title}
            placeholder="公司 / 项目"
            aria-label="条目标题"
            onChange={(event) => set({ title: event.target.value })}
          />
          <TextInput
            className="font-mono text-[13px]"
            value={entry.period}
            placeholder="2021.03 – 2023.06"
            aria-label="时间区间"
            onChange={(event) => set({ period: event.target.value })}
          />
          <TextInput
            className="col-span-2"
            value={entry.subtitle}
            placeholder="角色 / 职位"
            aria-label="条目角色"
            onChange={(event) => set({ subtitle: event.target.value })}
          />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <MiniButton label="上移条目" disabled={index === 0} onClick={() => onMove(-1)}>
            <IconChevronDown size={14} className="rotate-180" />
          </MiniButton>
          <MiniButton label="下移条目" disabled={index === total - 1} onClick={() => onMove(1)}>
            <IconChevronDown size={14} />
          </MiniButton>
          <MiniButton label="删除条目" danger onClick={onDelete}>
            <IconTrash size={14} />
          </MiniButton>
        </div>
      </div>
      <TextArea
        rows={4}
        value={entry.bullets.join('\n')}
        placeholder="一行一条要点"
        aria-label="条目要点"
        // 不能过滤空行：Enter 产生的空串被滤掉后受控 textarea 会立刻回写，
        // 换行消失、光标继续拼在同一行（只有两侧都非空的中间行能留下）。
        // 首尾空行留到失焦时再清理。
        onChange={(event) => set({ bullets: event.target.value.split('\n').map((line) => line.trim()) })}
        onBlur={() => set({ bullets: trimBulletLines(entry.bullets) })}
      />
    </div>
  )
}

function trimBulletLines(bullets: string[]): string[] {
  let start = 0
  let end = bullets.length
  while (start < end && !bullets[start].trim()) start += 1
  while (end > start && !bullets[end - 1].trim()) end -= 1
  return bullets.slice(start, end)
}

function EntriesBody({ section, onChange }: SectionBodyProps) {
  const setEntry = (index: number, next: EntryItem) => {
    onChange({ ...section, entries: section.entries.map((entry, i) => (i === index ? next : entry)) })
  }

  const moveEntry = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= section.entries.length) return
    const entries = [...section.entries]
    const moved = entries[index]
    entries[index] = entries[target]
    entries[target] = moved
    onChange({ ...section, entries })
  }

  return (
    <div className="flex flex-col gap-2">
      {section.entries.map((entry, index) => (
        <EntryEditor
          key={index}
          entry={entry}
          index={index}
          total={section.entries.length}
          onChange={(next) => setEntry(index, next)}
          onMove={(delta) => moveEntry(index, delta)}
          onDelete={() => onChange({ ...section, entries: section.entries.filter((_, i) => i !== index) })}
        />
      ))}
      <AddButton onClick={() => onChange({ ...section, entries: [...section.entries, emptyEntry()] })}>
        添加条目
      </AddButton>
    </div>
  )
}

function TagsBody({ section, onChange }: SectionBodyProps) {
  const [draft, setDraft] = useState('')

  const commit = (incoming: string[]) => {
    const tags = appendTags(section.tags, incoming)
    if (tags.length !== section.tags.length) onChange({ ...section, tags })
  }

  const handleChange = (raw: string) => {
    if (!TAG_SEPARATOR_RE.test(raw)) {
      setDraft(raw)
      return
    }
    const parts = raw.split(TAG_SEPARATOR_RE)
    const rest = parts.pop() ?? ''
    commit(parts)
    setDraft(rest)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    commit([draft])
    setDraft('')
  }

  return (
    <div className="flex flex-col gap-2">
      {section.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {section.tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-lg bg-surface2/80 py-0.5 pl-2 pr-1 text-[13px] text-body2"
            >
              {tag}
              <button
                type="button"
                title={`删除标签 ${tag}`}
                aria-label={`删除标签 ${tag}`}
                onClick={() => onChange({ ...section, tags: section.tags.filter((item) => item !== tag) })}
                className="flex h-5 w-5 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
              >
                <IconX size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <TextInput
        value={draft}
        placeholder="输入技能后回车，或用逗号 / 顿号分隔"
        aria-label="技能标签输入"
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
    </div>
  )
}

function TextBody({ section, onChange }: SectionBodyProps) {
  return (
    <TextArea
      rows={5}
      value={section.text}
      placeholder="支持多行正文，一行一段"
      aria-label="分区正文"
      onChange={(event) => onChange({ ...section, text: event.target.value })}
    />
  )
}

interface SectionCardProps {
  section: DocSection
  index: number
  total: number
  onChange: (next: DocSection) => void
  onMove: (delta: -1 | 1) => void
  onDelete: () => void
}

function SectionCard({ section, index, total, onChange, onMove, onDelete }: SectionCardProps) {
  return (
    <Card>
      <div className="flex items-center gap-2">
        <input
          value={section.label}
          placeholder="分区名称"
          aria-label="分区名称"
          onChange={(event) => onChange({ ...section, label: event.target.value })}
          className="min-w-0 flex-1 rounded-lg bg-transparent px-1 py-0.5 text-[14px] font-semibold text-body placeholder:text-muted/70 hover:bg-surface2/60 focus:bg-surface2/60 focus:outline-none"
        />
        <KindBadge kind={section.kind} />
        <div className="flex shrink-0 items-center gap-0.5">
          <MiniButton label="上移分区" disabled={index === 0} onClick={() => onMove(-1)}>
            <IconChevronDown size={14} className="rotate-180" />
          </MiniButton>
          <MiniButton label="下移分区" disabled={index === total - 1} onClick={() => onMove(1)}>
            <IconChevronDown size={14} />
          </MiniButton>
          <MiniButton label="删除分区" danger onClick={onDelete}>
            <IconTrash size={14} />
          </MiniButton>
        </div>
      </div>

      {section.kind === 'fields' && <FieldsBody section={section} onChange={onChange} />}
      {section.kind === 'entries' && <EntriesBody section={section} onChange={onChange} />}
      {section.kind === 'tags' && <TagsBody section={section} onChange={onChange} />}
      {section.kind === 'text' && <TextBody section={section} onChange={onChange} />}
    </Card>
  )
}

export default function ResumeEditor({ doc, onChange }: ResumeEditorProps) {
  const updateSection = (index: number, next: DocSection) => {
    onChange({ ...doc, sections: doc.sections.map((section, i) => (i === index ? next : section)) })
  }

  const moveSection = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= doc.sections.length) return
    const sections = [...doc.sections]
    const moved = sections[index]
    sections[index] = sections[target]
    sections[target] = moved
    onChange({ ...doc, sections })
  }

  const removeSection = (index: number) => {
    onChange({ ...doc, sections: doc.sections.filter((_, i) => i !== index) })
  }

  const addSection = (preset?: { key: string; label: string; kind: SectionKind }) => {
    const section = emptySection(preset)
    onChange({
      ...doc,
      sections: [...doc.sections, { ...section, key: uniqueSectionKey(section.key, doc.sections) }],
    })
  }

  const addCustomSection = () => {
    const section = emptySection()
    onChange({
      ...doc,
      sections: [...doc.sections, { ...section, key: uniqueSectionKey(section.key, doc.sections) }],
    })
  }

  return (
    // 单列栅格会把 360px 的预览 aside 挤到编辑列下方，且行高按内容撑开，
    // 编辑列自己的 overflow-y-auto 永远不触发（外层还有 overflow-hidden 裁切）。
    // 宽窗口下必须显式两列 + 单一 minmax 行，否则底部分区不可达。
    <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] gap-5 min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(300px,32%)]">
      <div className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto px-1.5 py-1">
        <Card>
          <h3 className="text-[13px] font-semibold text-body2">基本信息</h3>
          <div className="grid grid-cols-2 gap-3">
            <Field label="姓名">
              <TextInput
                value={doc.name}
                placeholder="张三"
                onChange={(event) => onChange({ ...doc, name: event.target.value })}
              />
            </Field>
            <Field label="手机号">
              <TextInput
                value={doc.phone}
                placeholder="138 0000 0000"
                onChange={(event) => onChange({ ...doc, phone: event.target.value })}
              />
            </Field>
          </div>
          <Field label="邮箱">
            <TextInput
              type="email"
              value={doc.email}
              placeholder="you@example.com"
              onChange={(event) => onChange({ ...doc, email: event.target.value })}
            />
          </Field>
          <Field label="一句话标签">
            <TextInput
              value={doc.label}
              placeholder="全栈工程师 · 5 年经验"
              onChange={(event) => onChange({ ...doc, label: event.target.value })}
            />
          </Field>
        </Card>

        {doc.sections.map((section, index) => (
          <SectionCard
            key={section.key}
            section={section}
            index={index}
            total={doc.sections.length}
            onChange={(next) => updateSection(index, next)}
            onMove={(delta) => moveSection(index, delta)}
            onDelete={() => removeSection(index)}
          />
        ))}

        <Card>
          <h3 className="text-[13px] font-semibold text-body2">添加分区</h3>
          <div className="flex flex-wrap gap-2">
            {SECTION_PRESETS.map((preset) => (
              <Button key={preset.key} size="sm" variant="ghost" onClick={() => addSection(preset)}>
                <IconPlus size={13} />
                {preset.label}
              </Button>
            ))}
            <Button size="sm" variant="subtle" onClick={addCustomSection}>
              <IconPlus size={13} />
              自定义分区
            </Button>
          </div>
        </Card>
      </div>

      <aside
        aria-label="简历预览"
        className="hidden min-h-0 overflow-y-auto px-1.5 py-1 min-[1100px]:block"
      >
        <DocView doc={doc} />
      </aside>
    </div>
  )
}
