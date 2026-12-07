import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

import PaperPreview from './paper'
import type { ResumeDoc } from './parse'
import type { TemplateStyle } from './style'
import { Badge, ConfirmButton, cn } from '../ui'
import { IconCheck, IconPlus, IconTrash } from '../ui/icons'

export interface TemplateCardData {
  id: string
  title: string
  style: TemplateStyle
  builtin: boolean
}

interface TemplateGalleryProps {
  templates: TemplateCardData[]
  activeId: string
  sample: ResumeDoc
  onApply: (tpl: TemplateCardData) => void
  onDelete?: (tpl: TemplateCardData) => void
  onSaveCurrent: () => void
  saving?: boolean
}

/** A4 宽 210mm 换算成 CSS px，与 paper.tsx 的 PAGE_WIDTH_PX 同源。 */
const PAGE_WIDTH_PX = (210 * 96) / 25.4
const INITIAL_THUMB_ZOOM = 0.4

/**
 * 缩略图倍率 = 卡片宽度 / A4 宽度，让纸正好铺满卡片。
 * 不设上限：之前封顶 0.34，三栏时纸只有 270px、卡片两侧各留一大片空白，
 * 看起来又小又空。列数（见下方 grid）负责控制卡片大小，倍率只负责铺满。
 */
function useThumbZoom(): { ref: RefObject<HTMLDivElement>; zoom: number } {
  const ref = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(INITIAL_THUMB_ZOOM)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return

    const update = () => {
      const width = element.clientWidth
      if (width <= 0) return
      const next = width / PAGE_WIDTH_PX
      setZoom((prev) => (Math.abs(prev - next) < 0.001 ? prev : next))
    }

    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return { ref, zoom }
}

function TemplateCard({
  template,
  sample,
  active,
  disabled,
  onApply,
  onDelete,
}: {
  template: TemplateCardData
  sample: ResumeDoc
  active: boolean
  disabled: boolean
  onApply: (tpl: TemplateCardData) => void
  onDelete?: (tpl: TemplateCardData) => void
}) {
  const { ref, zoom } = useThumbZoom()
  const showDelete = !template.builtin && Boolean(onDelete)

  return (
    <div
      className={cn(
        'group flex flex-col gap-2 rounded-2xl border p-1.5 transition-colors duration-150',
        active
          ? 'border-accent bg-accent-soft/40 ring-1 ring-accent/25'
          : 'border-line bg-surface hover:border-line-strong',
      )}
    >
      <div
        ref={ref}
        className="relative aspect-[3/4] overflow-hidden rounded-xl bg-white ring-1 ring-black/5"
      >
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <PaperPreview doc={sample} style={template.style} zoom={zoom} />
        </div>

        <button
          type="button"
          disabled={disabled}
          onClick={() => onApply(template)}
          aria-label={`应用模板「${template.title}」`}
          className="absolute inset-0 z-10 flex items-end justify-center rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent disabled:cursor-default"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[#0b1220]/40 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none relative z-10 mb-3 inline-flex translate-y-1 items-center gap-1 rounded-full bg-white/95 px-3 py-1 text-[12px] font-medium text-body opacity-0 shadow-[var(--shadow-sm)] transition-all duration-150 group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100"
          >
            <IconCheck size={12} />
            应用
          </span>
        </button>

        {active && (
          <span className="pointer-events-none absolute left-1.5 top-1.5 z-20 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-fg shadow-[var(--shadow-xs)]">
            <IconCheck size={11} />
            当前
          </span>
        )}

        {showDelete && onDelete && (
          <div className="absolute right-1.5 top-1.5 z-20">
            <ConfirmButton
              onConfirm={() => onDelete(template)}
              ariaLabel={`删除模板「${template.title}」`}
              title="删除模板"
              confirmClassName="rounded-full"
              className="flex h-7 w-7 items-center justify-center rounded-full bg-white/95 text-muted shadow-[var(--shadow-xs)] transition-colors hover:bg-white hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <IconTrash size={14} />
            </ConfirmButton>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 px-1 pb-1">
        <span className="truncate text-[13.5px] font-medium text-body" title={template.title}>
          {template.title}
        </span>
        <Badge tone={template.builtin ? 'neutral' : 'accent'}>{template.builtin ? '内置' : '我的'}</Badge>
      </div>
    </div>
  )
}

/**
 * 模板画廊：内置与用户模板的 A4 缩略图网格。
 * 选中应用由父车道负责，组件只上报 TemplateCardData。
 */
export default function TemplateGallery({
  templates,
  activeId,
  sample,
  onApply,
  onDelete,
  onSaveCurrent,
  saving = false,
}: TemplateGalleryProps): JSX.Element {
  return (
    // 列数用容器查询而不是视口断点：窗口宽 ≠ 内容区宽（左侧还有 252px 导航栏），
    // 用 min-[...]: 时 1792 宽的窗口会误判成三列，卡片被压窄。
    <div className="@container">
      <div className="grid grid-cols-1 items-stretch gap-4 @[720px]:grid-cols-2 @[1500px]:grid-cols-3">
      {templates.map((template) => (
        <TemplateCard
          key={template.id}
          template={template}
          sample={sample}
          active={template.id === activeId}
          disabled={saving}
          onApply={onApply}
          onDelete={onDelete}
        />
      ))}

        <button
          type="button"
          onClick={onSaveCurrent}
        disabled={saving}
        aria-label="保存当前设计为模板"
        title="保存当前设计为模板"
        className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-line-strong/80 px-4 text-center text-muted transition-colors hover:border-accent/60 hover:bg-accent-soft/25 hover:text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-50"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-surface2/80">
          <IconPlus size={16} />
        </span>
        <span className="text-[13.5px] font-medium">{saving ? '保存中…' : '保存当前设计为模板'}</span>
          <span className="text-[12px] leading-snug text-muted">把当前样式存成「我的」模板</span>
        </button>
      </div>
    </div>
  )
}
