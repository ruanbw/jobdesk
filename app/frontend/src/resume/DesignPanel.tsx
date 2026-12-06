import type { ReactNode } from 'react'

import {
  BULLET_LABELS,
  ENTRY_ACCENT_LABELS,
  ENTRY_LAYOUT_LABELS,
  HEADING_LABELS,
  META_SEP_LABELS,
  TAG_LABELS,
  type EntryLayout,
  type HeadingStyle,
  type TemplateStyle,
} from './style'
import { Badge, Button, Card, SectionTitle, SegmentedControl, cn } from '../ui'
import SelectMenu from '../ui/SelectMenu'

interface Choice<T extends string> {
  value: T
  label: string
}

interface NumberChoice {
  value: string
  label: string
}

function labelOptions<T extends string>(labels: Record<T, string>): Choice<T>[] {
  return (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }))
}

function numberOptions(values: readonly number[], suffix = ''): NumberChoice[] {
  return values.map((value) => ({ value: String(value), label: `${value}${suffix}` }))
}

/**
 * 内置模板可能带 8.6pt、21pt、1.75 这类非标准值。分段里补一个「当前值」，
 * 否则受控控件没有任何选中项，用户看不出当前是多少。
 */
function withCurrent(options: NumberChoice[], current: number, suffix = ''): NumberChoice[] {
  const value = String(current)
  if (options.some((option) => option.value === value)) return options
  return [...options, { value, label: `${current}${suffix}` }].sort(
    (a, b) => Number(a.value) - Number(b.value),
  )
}

const NAME_ALIGN_OPTIONS: Choice<TemplateStyle['nameAlign']>[] = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' },
]

const NAME_SIZE_OPTIONS = numberOptions([18, 20, 22, 24])
const FONT_SIZE_OPTIONS = numberOptions([8.4, 8.8, 9.2, 9.6, 10])
const LINE_HEIGHT_OPTIONS = numberOptions([1.4, 1.55, 1.7, 1.8])
const SECTION_GAP_OPTIONS = numberOptions([3.2, 4.2, 5.2, 6.2])
const MARGIN_X_OPTIONS = numberOptions([12, 14, 16, 18, 20])
const MARGIN_Y_OPTIONS = numberOptions([10, 12, 14, 16, 18])

const HEADING_OPTIONS = labelOptions(HEADING_LABELS)
const ENTRY_LAYOUT_OPTIONS = labelOptions(ENTRY_LAYOUT_LABELS)
const ENTRY_ACCENT_OPTIONS = labelOptions(ENTRY_ACCENT_LABELS)
const TAG_OPTIONS = labelOptions(TAG_LABELS)
const BULLET_OPTIONS = labelOptions(BULLET_LABELS)
const META_SEP_OPTIONS = labelOptions(META_SEP_LABELS)

const ACCENT_PRESETS = [
  { value: '#0d9488', label: '青' },
  { value: '#2563eb', label: '蓝' },
  { value: '#334155', label: '石板灰' },
  { value: '#7c3aed', label: '紫' },
  { value: '#b45309', label: '琥珀' },
  { value: '#be123c', label: '玫红' },
] as const

function Control({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] font-medium text-body2">{label}</span>
      <div role="group" aria-label={label}>
        {children}
      </div>
    </div>
  )
}

function ColorControl({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <Control label={label}>
      <div className="flex items-center gap-2.5">
        <input
          type="color"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-label={`${label}，当前 ${value}`}
          className="h-9 w-12 shrink-0 cursor-pointer rounded-lg border border-line bg-surface2/60 p-0.5"
        />
        <span className="font-mono text-[12.5px] text-muted">{value.toUpperCase()}</span>
      </div>
    </Control>
  )
}

interface DesignPanelProps {
  style: TemplateStyle
  templateTitle: string
  dirty: boolean
  saving: boolean
  onChange: (next: TemplateStyle) => void
  onSave: () => void
  onReset: () => void
  children?: ReactNode
}

/**
 * 设计面板：把一份 TemplateStyle 的 16 个字段拆成颜色、版式、排版、间距四组。
 * 受控组件——所有改动立即回传 onChange，组件本身不保存草稿。
 */
export default function DesignPanel({
  style,
  templateTitle,
  dirty,
  saving,
  onChange,
  onSave,
  onReset,
  children,
}: DesignPanelProps): JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <SectionTitle>模板</SectionTitle>
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[14px] font-medium text-body" title={templateTitle}>
                {templateTitle}
              </span>
              {dirty && <Badge tone="accent">未保存</Badge>}
            </div>
            <p className="text-[12.5px] leading-relaxed text-muted">调整会实时预览，保存后写入当前模板。</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="subtle" size="sm" onClick={onReset} disabled={saving} aria-label="恢复模板默认">
              恢复模板默认
            </Button>
            <Button
              variant={dirty ? 'primary' : 'ghost'}
              size="sm"
              onClick={onSave}
              disabled={saving || !dirty}
              aria-label="保存模板设计"
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>
      </Card>

      {children}

      <Card>
        <SectionTitle>颜色</SectionTitle>
        <div className="flex flex-col gap-3">
          <ColorControl
            label="正文色"
            value={style.textColor}
            onChange={(value) => onChange({ ...style, textColor: value })}
          />
          <ColorControl
            label="次要色"
            value={style.mutedColor}
            onChange={(value) => onChange({ ...style, mutedColor: value })}
          />
          <ColorControl
            label="强调色"
            value={style.accentColor}
            onChange={(value) => onChange({ ...style, accentColor: value })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-body2">预设强调色</span>
          <div role="group" aria-label="预设强调色" className="flex flex-wrap items-center gap-2">
            {ACCENT_PRESETS.map((preset) => {
              const active = style.accentColor.toLowerCase() === preset.value
              return (
                <button
                  key={preset.value}
                  type="button"
                  aria-label={`将强调色设为${preset.label}（${preset.value}）`}
                  aria-pressed={active}
                  title={`${preset.label} ${preset.value}`}
                  onClick={() => onChange({ ...style, accentColor: preset.value })}
                  className={cn(
                    'h-7 w-7 rounded-full border transition-transform duration-150 hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
                    active ? 'border-body ring-2 ring-accent/40' : 'border-black/10',
                  )}
                  style={{ backgroundColor: preset.value }}
                />
              )
            })}
          </div>
        </div>
      </Card>

      <Card>
        <SectionTitle>版式</SectionTitle>
        <div className="flex flex-col gap-3.5">
          <Control label="姓名对齐">
            <SegmentedControl
              value={style.nameAlign}
              options={NAME_ALIGN_OPTIONS}
              onChange={(value) => onChange({ ...style, nameAlign: value })}
              className="w-full"
            />
          </Control>

          <Control label="姓名大小（pt）">
            <SegmentedControl
              value={String(style.nameSize)}
              options={withCurrent(NAME_SIZE_OPTIONS, style.nameSize)}
              onChange={(value) => onChange({ ...style, nameSize: Number(value) })}
              className="w-full"
            />
          </Control>

          <Control label="分区标题样式">
            <SelectMenu
              value={style.heading}
              options={HEADING_OPTIONS}
              onChange={(value) => onChange({ ...style, heading: value as HeadingStyle })}
              title="分区标题样式"
              className="w-full"
            />
          </Control>

          <Control label="条目布局">
            <SelectMenu
              value={style.entryLayout}
              options={ENTRY_LAYOUT_OPTIONS}
              onChange={(value) => onChange({ ...style, entryLayout: value as EntryLayout })}
              title="条目布局"
              className="w-full"
            />
          </Control>

          <Control label="条目装饰">
            <SegmentedControl
              value={style.entryAccent}
              options={ENTRY_ACCENT_OPTIONS}
              onChange={(value) => onChange({ ...style, entryAccent: value })}
              className="w-full"
            />
          </Control>

          <Control label="技能标签">
            <SegmentedControl
              value={style.tags}
              options={TAG_OPTIONS}
              onChange={(value) => onChange({ ...style, tags: value })}
              className="w-full"
            />
          </Control>

          <Control label="要点符号">
            <SegmentedControl
              value={style.bullet}
              options={BULLET_OPTIONS}
              onChange={(value) => onChange({ ...style, bullet: value })}
              className="w-full"
            />
          </Control>

          <Control label="元信息分隔">
            <SegmentedControl
              value={style.metaSep}
              options={META_SEP_OPTIONS}
              onChange={(value) => onChange({ ...style, metaSep: value })}
              className="w-full"
            />
          </Control>
        </div>
      </Card>

      <Card>
        <SectionTitle>排版</SectionTitle>
        <div className="flex flex-col gap-3.5">
          <Control label="正文字号（pt）">
            <SegmentedControl
              value={String(style.fontSize)}
              options={withCurrent(FONT_SIZE_OPTIONS, style.fontSize)}
              onChange={(value) => onChange({ ...style, fontSize: Number(value) })}
              className="w-full"
            />
          </Control>

          <Control label="行高">
            <SegmentedControl
              value={String(style.lineHeight)}
              options={withCurrent(LINE_HEIGHT_OPTIONS, style.lineHeight)}
              onChange={(value) => onChange({ ...style, lineHeight: Number(value) })}
              className="w-full"
            />
          </Control>
        </div>
      </Card>

      <Card>
        <SectionTitle>间距</SectionTitle>
        <div className="flex flex-col gap-3.5">
          <Control label="分区间距（mm）">
            <SegmentedControl
              value={String(style.sectionGap)}
              options={withCurrent(SECTION_GAP_OPTIONS, style.sectionGap)}
              onChange={(value) => onChange({ ...style, sectionGap: Number(value) })}
              className="w-full"
            />
          </Control>

          <Control label="页边距 X（mm）">
            <SegmentedControl
              value={String(style.marginX)}
              options={withCurrent(MARGIN_X_OPTIONS, style.marginX)}
              onChange={(value) => onChange({ ...style, marginX: Number(value) })}
              className="w-full"
            />
          </Control>

          <Control label="页边距 Y（mm）">
            <SegmentedControl
              value={String(style.marginY)}
              options={withCurrent(MARGIN_Y_OPTIONS, style.marginY)}
              onChange={(value) => onChange({ ...style, marginY: Number(value) })}
              className="w-full"
            />
          </Control>
        </div>
      </Card>
    </div>
  )
}
