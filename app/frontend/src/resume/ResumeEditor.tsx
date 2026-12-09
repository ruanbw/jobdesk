import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

import type { DocSection, EntryItem, FieldItem, ResumeDoc, SectionKind } from './parse'
import { SECTION_PRESETS, emptyEntry, emptyField, emptySection } from './parse'
import PaperPreview from './paper'
import type { TemplateStyle } from './style'
import SelectMenu, { type MenuOption } from '../ui/SelectMenu'
import { Badge, Button, Card, ConfirmButton, Field, TextArea, TextInput, cn } from '../ui'
import {
  IconChevronDown,
  IconCompose,
  IconEye,
  IconGrip,
  IconPlus,
  IconTrash,
  IconX,
} from '../ui/icons'

interface ResumeEditorProps {
  doc: ResumeDoc
  style: TemplateStyle
  onChange: (next: ResumeDoc) => void
}

const KIND_LABEL: Record<SectionKind, string> = {
  fields: '求职期望',
  entries: '经历条目',
  tags: '技能标签',
  text: '正文',
}

const TAG_SEPARATOR_RE = /[，,、]/

// 三类 sortable 共用同一个 DndContext，id 前缀必须互不重叠，
// 否则分区、条目、字段会互相抢 droppable。
const SECTION_PREFIX = 'sec:'
const ENTRY_PREFIX = 'ent:'
const FIELD_PREFIX = 'fld:'
const ENTRIES_PREFIX = 'entries:'

const BASIC_INFO_TARGET = '__basic__'

const CUSTOM_SECTION_VALUE = '__custom__'
const ADD_SECTION_OPTIONS: MenuOption[] = [
  ...SECTION_PRESETS.map((preset) => ({
    value: preset.key,
    label: preset.label,
    group: '预设分区',
    description: KIND_LABEL[preset.kind],
  })),
  { value: CUSTOM_SECTION_VALUE, label: '自定义分区', group: '其他', description: '空白正文分区' },
]

const ZOOM_STEPS = [0.5, 0.6, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]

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

type DragKind = 'section' | 'entry' | 'field'

function dragKindOf(id: string): DragKind | null {
  if (id.startsWith(SECTION_PREFIX)) return 'section'
  if (id.startsWith(ENTRY_PREFIX)) return 'entry'
  if (id.startsWith(FIELD_PREFIX)) return 'field'
  return null
}

// 嵌套 sortable 下默认碰撞检测会把条目当成分区、把字段当成条目。
// 按当前拖拽对象的类型收窄候选容器：分区只和分区比，条目只在条目/条目容器里比，
// 字段只和字段比（字段只支持分区内排序）。
const collisionDetection: CollisionDetection = (args) => {
  const kind = dragKindOf(String(args.active.id))
  if (!kind) return closestCorners(args)
  const droppableContainers = args.droppableContainers.filter((container) => {
    const id = String(container.id)
    if (kind === 'section') return id.startsWith(SECTION_PREFIX)
    if (kind === 'entry') return id.startsWith(ENTRY_PREFIX) || id.startsWith(ENTRIES_PREFIX)
    return id.startsWith(FIELD_PREFIX)
  })
  return closestCorners({ ...args, droppableContainers })
}

interface EntryLocation {
  sectionIndex: number
  entryIndex: number
}

interface FieldLocation {
  sectionIndex: number
  fieldIndex: number
}

function locateEntry(sections: DocSection[], entryId: string): EntryLocation | null {
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const entryIndex = sections[sectionIndex].entries.findIndex((entry) => entry.id === entryId)
    if (entryIndex >= 0) return { sectionIndex, entryIndex }
  }
  return null
}

function locateField(sections: DocSection[], fieldId: string): FieldLocation | null {
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const fieldIndex = sections[sectionIndex].fields.findIndex((field) => field.id === fieldId)
    if (fieldIndex >= 0) return { sectionIndex, fieldIndex }
  }
  return null
}

function sectionSummary(section: DocSection): string {
  switch (section.kind) {
    case 'fields': {
      const count = section.fields.filter((field) => field.label.trim() || field.value.trim()).length
      return count > 0 ? `${count} 个字段` : '暂无内容'
    }
    case 'entries': {
      const entries = section.entries.filter(
        (entry) =>
          entry.title.trim() ||
          entry.subtitle.trim() ||
          entry.period.trim() ||
          entry.bullets.some((bullet) => bullet.trim()),
      )
      if (entries.length === 0) return '暂无内容'
      const bullets = entries.reduce(
        (sum, entry) => sum + entry.bullets.filter((bullet) => bullet.trim()).length,
        0,
      )
      return `${entries.length} 段经历 · ${bullets} 条要点`
    }
    case 'tags':
      return section.tags.length > 0 ? `${section.tags.length} 个标签` : '暂无内容'
    default: {
      const lines = section.text.split('\n').filter((line) => line.trim()).length
      return lines > 0 ? `${lines} 行正文` : '暂无内容'
    }
  }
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

function OutlineChip({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 whitespace-nowrap rounded-full border border-line bg-surface px-2.5 py-1 text-[12.5px] text-body2 transition-colors hover:border-line-strong hover:bg-surface2 hover:text-body"
    >
      {children}
    </button>
  )
}

const GRIP_CLASS =
  'flex h-6 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted transition-colors hover:bg-surface2 hover:text-body active:cursor-grabbing'

interface SectionBodyProps {
  section: DocSection
  onChange: (next: DocSection) => void
}

function SortableField({
  field,
  onChange,
  onDelete,
}: {
  field: FieldItem
  onChange: (patch: Partial<FieldItem>) => void
  onDelete: () => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: `${FIELD_PREFIX}${field.id}` })

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn('flex items-center gap-2', isDragging && 'opacity-50')}
    >
      <button
        ref={setActivatorNodeRef}
        {...attributes}
        {...(listeners ?? {})}
        type="button"
        title="拖动字段"
        aria-label="拖动字段"
        className={GRIP_CLASS}
      >
        <IconGrip size={14} />
      </button>
      <TextInput
        className="w-[132px] shrink-0"
        value={field.label}
        placeholder="标签"
        aria-label="字段标签"
        onChange={(event) => onChange({ label: event.target.value })}
      />
      <TextInput
        value={field.value}
        placeholder="内容"
        aria-label="字段内容"
        onChange={(event) => onChange({ value: event.target.value })}
      />
      <ConfirmButton
        onConfirm={onDelete}
        title="删除这一行"
        ariaLabel="删除这一行"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-danger transition-colors hover:bg-danger-soft"
      >
        <IconTrash size={14} />
      </ConfirmButton>
    </div>
  )
}

function FieldsBody({ section, onChange }: SectionBodyProps) {
  const setField = (id: string, patch: Partial<FieldItem>) => {
    onChange({
      ...section,
      fields: section.fields.map((field) => (field.id === id ? { ...field, ...patch } : field)),
    })
  }

  return (
    <SortableContext
      items={section.fields.map((field) => `${FIELD_PREFIX}${field.id}`)}
      strategy={verticalListSortingStrategy}
    >
      <div className="flex flex-col gap-2">
        {section.fields.map((field) => (
          <SortableField
            key={field.id}
            field={field}
            onChange={(patch) => setField(field.id, patch)}
            onDelete={() => onChange({ ...section, fields: section.fields.filter((item) => item.id !== field.id) })}
          />
        ))}
        <AddButton onClick={() => onChange({ ...section, fields: [...section.fields, emptyField()] })}>
          添加一行
        </AddButton>
      </div>
    </SortableContext>
  )
}

function trimBulletLines(bullets: string[]): string[] {
  let start = 0
  let end = bullets.length
  while (start < end && !bullets[start].trim()) start += 1
  while (end > start && !bullets[end - 1].trim()) end -= 1
  return bullets.slice(start, end)
}

function SortableEntry({
  entry,
  index,
  total,
  onChange,
  onMove,
  onDelete,
}: {
  entry: EntryItem
  index: number
  total: number
  onChange: (next: EntryItem) => void
  onMove: (delta: -1 | 1) => void
  onDelete: () => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: `${ENTRY_PREFIX}${entry.id}` })
  const set = (patch: Partial<EntryItem>) => onChange({ ...entry, ...patch })

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        'flex flex-col gap-2 rounded-xl border border-line bg-canvas/50 p-3',
        isDragging && 'opacity-50',
      )}
    >
      <div className="flex items-start gap-2">
        <button
          ref={setActivatorNodeRef}
          {...attributes}
          {...(listeners ?? {})}
          type="button"
          title="拖动条目"
          aria-label="拖动条目"
          className={cn(GRIP_CLASS, 'mt-1')}
        >
          <IconGrip size={14} />
        </button>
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
          <ConfirmButton
            onConfirm={onDelete}
            title="删除条目"
            ariaLabel="删除条目"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-danger transition-colors hover:bg-danger-soft"
          >
            <IconTrash size={14} />
          </ConfirmButton>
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

interface EntriesBodyProps extends SectionBodyProps {
  highlight: boolean
}

function EntriesBody({ section, onChange, highlight }: EntriesBodyProps) {
  const { setNodeRef, isOver } = useDroppable({ id: `${ENTRIES_PREFIX}${section.key}` })

  const setEntry = (id: string, next: EntryItem) => {
    onChange({ ...section, entries: section.entries.map((entry) => (entry.id === id ? next : entry)) })
  }

  const moveEntry = (id: string, delta: -1 | 1) => {
    const index = section.entries.findIndex((entry) => entry.id === id)
    const target = index + delta
    if (index < 0 || target < 0 || target >= section.entries.length) return
    onChange({ ...section, entries: arrayMove(section.entries, index, target) })
  }

  return (
    <div
      ref={setNodeRef}
      className={cn(
        'flex min-h-[60px] flex-col gap-2 rounded-xl border border-dashed p-1 transition-colors',
        highlight || isOver ? 'border-accent/60 bg-accent-soft' : 'border-transparent',
      )}
    >
      <SortableContext
        items={section.entries.map((entry) => `${ENTRY_PREFIX}${entry.id}`)}
        strategy={verticalListSortingStrategy}
      >
        {section.entries.map((entry, index) => (
          <SortableEntry
            key={entry.id}
            entry={entry}
            index={index}
            total={section.entries.length}
            onChange={(next) => setEntry(entry.id, next)}
            onMove={(delta) => moveEntry(entry.id, delta)}
            onDelete={() => onChange({ ...section, entries: section.entries.filter((item) => item.id !== entry.id) })}
          />
        ))}
      </SortableContext>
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
        onBlur={() => {
          // 失焦/折叠分区时把未回车的草稿一并提交，避免组件卸载后静默丢失
          if (draft.trim()) commit([draft])
          setDraft('')
        }}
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

interface SortableSectionProps {
  section: DocSection
  index: number
  total: number
  collapsed: boolean
  highlightEntries: boolean
  onChange: (next: DocSection) => void
  onToggle: () => void
  onMove: (delta: -1 | 1) => void
  onDelete: () => void
  registerNode: (key: string, node: HTMLDivElement | null) => void
}

function SortableSection({
  section,
  index,
  total,
  collapsed,
  highlightEntries,
  onChange,
  onToggle,
  onMove,
  onDelete,
  registerNode,
}: SortableSectionProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: `${SECTION_PREFIX}${section.key}` })

  const setScrollNode = useCallback(
    (node: HTMLDivElement | null) => registerNode(section.key, node),
    [registerNode, section.key],
  )

  const bodyId = `resume-section-body-${section.key}`

  return (
    <div ref={setScrollNode}>
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Transform.toString(transform), transition }}
        className={cn(isDragging && 'opacity-60')}
      >
        <Card>
          <div className="flex items-center gap-1.5">
            <button
              ref={setActivatorNodeRef}
              {...attributes}
              {...(listeners ?? {})}
              type="button"
              title="拖动分区"
              aria-label="拖动分区"
              className={GRIP_CLASS}
            >
              <IconGrip size={15} />
            </button>
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-controls={collapsed ? undefined : bodyId}
              aria-label={collapsed ? '展开分区' : '折叠分区'}
              title={collapsed ? '展开分区' : '折叠分区'}
              onClick={onToggle}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface2 hover:text-body"
            >
              <IconChevronDown
                size={15}
                className={cn('transition-transform duration-150', collapsed && '-rotate-90')}
              />
            </button>
            <input
              value={section.label}
              placeholder="分区名称"
              aria-label="分区名称"
              onChange={(event) => onChange({ ...section, label: event.target.value })}
              className="min-w-0 flex-1 rounded-md border-b border-dashed border-transparent bg-transparent px-1.5 py-0.5 text-[14px] font-semibold text-body transition-colors placeholder:text-muted/70 hover:border-line-strong hover:bg-surface2/60 focus:border-accent/50 focus:bg-surface2/60 focus:outline-none"
            />
            {collapsed && (
              <span className="max-w-[42%] shrink-0 truncate text-[12px] text-muted">{sectionSummary(section)}</span>
            )}
            <KindBadge kind={section.kind} />
            <div className="flex shrink-0 items-center gap-0.5">
              <MiniButton label="上移分区" disabled={index === 0} onClick={() => onMove(-1)}>
                <IconChevronDown size={14} className="rotate-180" />
              </MiniButton>
              <MiniButton label="下移分区" disabled={index === total - 1} onClick={() => onMove(1)}>
                <IconChevronDown size={14} />
              </MiniButton>
              <ConfirmButton
                onConfirm={onDelete}
                title="删除分区"
                ariaLabel="删除分区"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
              >
                <IconTrash size={14} />
              </ConfirmButton>
            </div>
          </div>

          {!collapsed && (
            <div id={bodyId}>
              {section.kind === 'fields' && <FieldsBody section={section} onChange={onChange} />}
              {section.kind === 'entries' && (
                <EntriesBody section={section} onChange={onChange} highlight={highlightEntries} />
              )}
              {section.kind === 'tags' && <TagsBody section={section} onChange={onChange} />}
              {section.kind === 'text' && <TextBody section={section} onChange={onChange} />}
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}

export default function ResumeEditor({ doc, style, onChange }: ResumeEditorProps) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [focusPreview, setFocusPreview] = useState(false)
  const [zoom, setZoom] = useState<'fit' | number>('fit')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)

  const sectionNodesRef = useRef(new Map<string, HTMLDivElement>())
  const basicInfoRef = useRef<HTMLDivElement>(null)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const registerSectionNode = useCallback((key: string, node: HTMLDivElement | null) => {
    if (node) sectionNodesRef.current.set(key, node)
    else sectionNodesRef.current.delete(key)
  }, [])

  const scrollTo = (target: string) => {
    requestAnimationFrame(() => {
      const node = target === BASIC_INFO_TARGET ? basicInfoRef.current : sectionNodesRef.current.get(target)
      node?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  const jumpToBasicInfo = () => {
    setFocusPreview(false)
    scrollTo(BASIC_INFO_TARGET)
  }

  const jumpToSection = (key: string) => {
    setFocusPreview(false)
    setCollapsed((prev) => (prev[key] ? { ...prev, [key]: false } : prev))
    scrollTo(key)
  }

  const toggleSection = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const updateSection = (key: string, next: DocSection) => {
    onChange({ ...doc, sections: doc.sections.map((section) => (section.key === key ? next : section)) })
  }

  const moveSection = (key: string, delta: -1 | 1) => {
    const index = doc.sections.findIndex((section) => section.key === key)
    const target = index + delta
    if (index < 0 || target < 0 || target >= doc.sections.length) return
    onChange({ ...doc, sections: arrayMove(doc.sections, index, target) })
  }

  const removeSection = (key: string) => {
    onChange({ ...doc, sections: doc.sections.filter((section) => section.key !== key) })
  }

  const insertSection = (preset?: { key: string; label: string; kind: SectionKind }) => {
    const base = emptySection(preset)
    const key = uniqueSectionKey(base.key, doc.sections)
    onChange({ ...doc, sections: [...doc.sections, { ...base, key }] })
    setCollapsed((prev) => ({ ...prev, [key]: false }))
    setFocusPreview(false)
    scrollTo(key)
  }

  const handleAddSection = (value: string) => {
    if (value === CUSTOM_SECTION_VALUE) {
      insertSection()
      return
    }
    const preset = SECTION_PRESETS.find((item) => item.key === value)
    if (preset) insertSection(preset)
  }

  const stepZoom = (direction: -1 | 1) => {
    const current = zoom === 'fit' ? 1 : zoom
    const next =
      direction === 1
        ? ZOOM_STEPS.find((step) => step > current + 0.001)
        : [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001)
    if (next !== undefined) setZoom(next)
  }

  const entryDropTargetKey = useMemo(() => {
    if (!activeId || !activeId.startsWith(ENTRY_PREFIX) || !overId) return null
    if (overId.startsWith(ENTRIES_PREFIX)) return overId.slice(ENTRIES_PREFIX.length)
    if (overId.startsWith(ENTRY_PREFIX)) {
      const entryId = overId.slice(ENTRY_PREFIX.length)
      return doc.sections.find((section) => section.entries.some((entry) => entry.id === entryId))?.key ?? null
    }
    return null
  }, [activeId, overId, doc.sections])

  const applyDrag = ({ active, over }: DragEndEvent) => {
    if (!over) return
    const activeKey = String(active.id)
    const overKey = String(over.id)

    if (activeKey.startsWith(SECTION_PREFIX)) {
      if (!overKey.startsWith(SECTION_PREFIX)) return
      const fromKey = activeKey.slice(SECTION_PREFIX.length)
      const toKey = overKey.slice(SECTION_PREFIX.length)
      if (fromKey === toKey) return
      const from = doc.sections.findIndex((section) => section.key === fromKey)
      const to = doc.sections.findIndex((section) => section.key === toKey)
      if (from < 0 || to < 0) return
      onChange({ ...doc, sections: arrayMove(doc.sections, from, to) })
      return
    }

    if (activeKey.startsWith(ENTRY_PREFIX)) {
      const from = locateEntry(doc.sections, activeKey.slice(ENTRY_PREFIX.length))
      if (!from) return

      let targetSectionIndex = -1
      let targetIndex = -1
      if (overKey.startsWith(ENTRY_PREFIX)) {
        const target = locateEntry(doc.sections, overKey.slice(ENTRY_PREFIX.length))
        if (!target) return
        targetSectionIndex = target.sectionIndex
        targetIndex = target.entryIndex
      } else if (overKey.startsWith(ENTRIES_PREFIX)) {
        targetSectionIndex = doc.sections.findIndex(
          (section) => section.key === overKey.slice(ENTRIES_PREFIX.length),
        )
        if (targetSectionIndex < 0) return
        targetIndex = doc.sections[targetSectionIndex].entries.length
      } else {
        return
      }
      if (doc.sections[targetSectionIndex].kind !== 'entries') return

      if (from.sectionIndex === targetSectionIndex) {
        if (from.entryIndex === targetIndex) return
        onChange({
          ...doc,
          sections: doc.sections.map((section, index) =>
            index === from.sectionIndex
              ? { ...section, entries: arrayMove(section.entries, from.entryIndex, targetIndex) }
              : section,
          ),
        })
        return
      }

      const source = doc.sections[from.sectionIndex]
      const target = doc.sections[targetSectionIndex]
      const moved = source.entries[from.entryIndex]
      const sourceEntries = source.entries.filter((_, index) => index !== from.entryIndex)
      const targetEntries = [...target.entries]
      targetEntries.splice(Math.min(targetIndex, targetEntries.length), 0, moved)
      onChange({
        ...doc,
        sections: doc.sections.map((section, index) => {
          if (index === from.sectionIndex) return { ...section, entries: sourceEntries }
          if (index === targetSectionIndex) return { ...section, entries: targetEntries }
          return section
        }),
      })
      return
    }

    if (activeKey.startsWith(FIELD_PREFIX)) {
      if (!overKey.startsWith(FIELD_PREFIX)) return
      const from = locateField(doc.sections, activeKey.slice(FIELD_PREFIX.length))
      const to = locateField(doc.sections, overKey.slice(FIELD_PREFIX.length))
      if (!from || !to || from.sectionIndex !== to.sectionIndex || from.fieldIndex === to.fieldIndex) return
      onChange({
        ...doc,
        sections: doc.sections.map((section, index) =>
          index === from.sectionIndex
            ? { ...section, fields: arrayMove(section.fields, from.fieldIndex, to.fieldIndex) }
            : section,
        ),
      })
    }
  }

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(String(event.active.id))
    setOverId(null)
  }

  const handleDragOver = (event: DragOverEvent) => {
    const next = event.over ? String(event.over.id) : null
    setOverId((prev) => (prev === next ? prev : next))
  }

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveId(null)
    setOverId(null)
    applyDrag(event)
  }

  const handleDragCancel = () => {
    setActiveId(null)
    setOverId(null)
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
        <div className="flex shrink-0 items-center gap-2 px-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
            <OutlineChip onClick={jumpToBasicInfo}>基本信息</OutlineChip>
            {doc.sections.map((section) => (
              <OutlineChip key={section.key} onClick={() => jumpToSection(section.key)}>
                {section.label.trim() || '未命名分区'}
              </OutlineChip>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {/* 专注预览时表单列是隐藏的，插入分区后无处可看，所以入口也一并收起来 */}
            {!focusPreview && (
              <SelectMenu
                value=""
                options={ADD_SECTION_OPTIONS}
                onChange={handleAddSection}
                placeholder="添加分区"
                leadingIcon={<IconPlus size={13} />}
                variant="ghost"
                minMenuWidth={190}
                title="添加分区"
              />
            )}
            <Button
              size="sm"
              variant={focusPreview ? 'ghost' : 'subtle'}
              aria-pressed={focusPreview}
              onClick={() => setFocusPreview((prev) => !prev)}
            >
              {focusPreview ? <IconCompose size={14} /> : <IconEye size={14} />}
              {focusPreview ? '返回编辑' : '专注预览'}
            </Button>
          </div>
        </div>

        <div
          className={cn(
            'grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-5',
            focusPreview
              ? 'grid-cols-1'
              : 'grid-cols-1 min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(320px,36%)]',
          )}
        >
          <div
            className={cn(
              'min-h-0 min-w-0 flex-col gap-3 overflow-y-auto px-1.5 py-1',
              focusPreview ? 'hidden' : 'flex',
            )}
          >
            <div ref={basicInfoRef}>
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
                </div>
              </Card>
            </div>

            <SortableContext
              items={doc.sections.map((section) => `${SECTION_PREFIX}${section.key}`)}
              strategy={verticalListSortingStrategy}
            >
              {doc.sections.map((section, index) => (
                <SortableSection
                  key={section.key}
                  section={section}
                  index={index}
                  total={doc.sections.length}
                  collapsed={collapsed[section.key] === true}
                  highlightEntries={entryDropTargetKey === section.key}
                  onChange={(next) => updateSection(section.key, next)}
                  onToggle={() => toggleSection(section.key)}
                  onMove={(delta) => moveSection(section.key, delta)}
                  onDelete={() => removeSection(section.key)}
                  registerNode={registerSectionNode}
                />
              ))}
            </SortableContext>

            {doc.sections.length === 0 && (
              <p className="rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">
                还没有分区，点右上角「添加分区」开始。
              </p>
            )}
          </div>

          <aside
            aria-label="简历预览"
            className={cn(
              'min-h-0 min-w-0 flex-col',
              focusPreview ? 'flex' : 'hidden min-[1100px]:flex',
            )}
          >
            <div className="flex shrink-0 items-center justify-between gap-2 rounded-xl bg-surface2/70 px-2 py-1">
              <div className="flex items-center gap-0.5">
                <MiniButton label="缩小预览" onClick={() => stepZoom(-1)}>
                  −
                </MiniButton>
                <span className="w-12 text-center text-[12px] font-medium tabular-nums text-body2">
                  {zoom === 'fit' ? '适配' : `${Math.round(zoom * 100)}%`}
                </span>
                <MiniButton label="放大预览" onClick={() => stepZoom(1)}>
                  <IconPlus size={13} />
                </MiniButton>
              </div>
              <Button
                size="sm"
                variant={zoom === 'fit' ? 'ghost' : 'subtle'}
                aria-pressed={zoom === 'fit'}
                onClick={() => setZoom('fit')}
              >
                适配
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
              <PaperPreview doc={doc} style={style} zoom={zoom} />
            </div>
          </aside>
        </div>
      </div>
    </DndContext>
  )
}
