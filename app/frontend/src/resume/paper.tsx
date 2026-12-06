import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'

import type { DocSection, ResumeDoc } from './parse'
import { isBulletLine, splitLines, stripBullet } from './parse'

export interface PaperPreviewProps {
  doc: ResumeDoc
  zoom: 'fit' | number
}

export const PAGE = {
  widthMm: 210,
  heightMm: 297,
  marginMm: { top: 14, bottom: 14, left: 16, right: 16 },
} as const

const MM_TO_PX = 96 / 25.4
const PAGE_WIDTH_PX = PAGE.widthMm * MM_TO_PX
const CONTENT_WIDTH_MM = PAGE.widthMm - PAGE.marginMm.left - PAGE.marginMm.right
const CONTENT_HEIGHT_MM = PAGE.heightMm - PAGE.marginMm.top - PAGE.marginMm.bottom
const CONTENT_HEIGHT_PX = CONTENT_HEIGHT_MM * MM_TO_PX

// 页码在纸外，高度 = 2mm 间距 + 9pt × 1.4 行高；占位高度要和实际排版一致，否则缩放后会留白/裁切
const PAGE_CAPTION_MM = 2 + 9 * 1.4 * (25.4 / 72)
const PAGE_GAP_MM = 8

const INK = '#1f2328'
const MUTED = '#6c727c'
const RULE = '#dfe2e7'
const PAPER_FONT = '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'

const bodyText: CSSProperties = {
  margin: 0,
  fontFamily: PAPER_FONT,
  color: INK,
  lineHeight: 1.55,
  overflowWrap: 'break-word',
}

type BlockPayload =
  | { kind: 'header'; name: string; meta: string[] }
  | { kind: 'sectionTitle'; label: string }
  | { kind: 'field'; label: string; value: string }
  | { kind: 'entryHeader'; title: string; period: string }
  | { kind: 'entrySubtitle'; subtitle: string }
  | { kind: 'bullet'; text: string }
  | { kind: 'tags'; tags: string[] }
  | { kind: 'paragraph'; text: string; bulleted: boolean }

interface PaperBlock {
  key: string
  paddingTopMm: number
  keepWithNext?: boolean
  payload: BlockPayload
}

function sectionHasContent(section: DocSection): boolean {
  switch (section.kind) {
    case 'fields':
      return section.fields.some((field) => field.label.trim() !== '' || field.value.trim() !== '')
    case 'entries':
      return section.entries.some(
        (entry) =>
          entry.title.trim() !== '' ||
          entry.subtitle.trim() !== '' ||
          entry.period.trim() !== '' ||
          entry.bullets.some((bullet) => bullet.trim() !== ''),
      )
    case 'tags':
      return section.tags.some((tag) => tag.trim() !== '')
    default:
      return section.text.trim() !== ''
  }
}

function buildBlocks(doc: ResumeDoc): PaperBlock[] {
  const blocks: PaperBlock[] = []
  const meta = [doc.label, doc.phone, doc.email].map((item) => item.trim()).filter(Boolean)

  // 页眉永远在流里：导出 PDF 对空姓名也会写「未填写姓名」，预览保持一致
  blocks.push({
    key: 'header',
    paddingTopMm: 0,
    payload: { kind: 'header', name: doc.name.trim() || '未填写姓名', meta },
  })

  doc.sections.forEach((section, sectionIndex) => {
    if (!sectionHasContent(section)) return

    const sectionKey = `section-${sectionIndex}`
    blocks.push({
      key: `${sectionKey}-title`,
      paddingTopMm: 4.2,
      // 标题必须和后面第一块内容同页，否则会出现标题孤零零落在页尾
      keepWithNext: true,
      payload: { kind: 'sectionTitle', label: section.label.trim() || '未命名分区' },
    })

    if (section.kind === 'fields') {
      section.fields.forEach((field, fieldIndex) => {
        const label = field.label.trim()
        const value = field.value.trim()
        if (!label && !value) return
        blocks.push({
          key: `${sectionKey}-field-${fieldIndex}`,
          paddingTopMm: 0.8,
          payload: { kind: 'field', label, value },
        })
      })
      return
    }

    if (section.kind === 'entries') {
      section.entries.forEach((entry, entryIndex) => {
        const title = entry.title.trim()
        const subtitle = entry.subtitle.trim()
        const period = entry.period.trim()
        const bullets = entry.bullets.map((bullet) => bullet.trim()).filter(Boolean)
        if (!title && !subtitle && !period && bullets.length === 0) return

        const entryKey = `${sectionKey}-entry-${entryIndex}`
        if (title || period) {
          blocks.push({
            key: `${entryKey}-head`,
            // 和 export.go 一致：第一条 0.6mm，之后每条先空 2.4mm 再空 0.6mm
            paddingTopMm: entryIndex === 0 ? 0.6 : 3,
            keepWithNext: Boolean(subtitle || bullets.length > 0),
            payload: { kind: 'entryHeader', title, period },
          })
        }
        if (subtitle) {
          blocks.push({
            key: `${entryKey}-subtitle`,
            paddingTopMm: 0.5,
            payload: { kind: 'entrySubtitle', subtitle },
          })
        }
        bullets.forEach((bullet, bulletIndex) => {
          blocks.push({
            key: `${entryKey}-bullet-${bulletIndex}`,
            paddingTopMm: 0.8,
            payload: { kind: 'bullet', text: bullet },
          })
        })
      })
      return
    }

    if (section.kind === 'tags') {
      const tags = section.tags.map((tag) => tag.trim()).filter(Boolean)
      if (tags.length > 0) {
        blocks.push({
          key: `${sectionKey}-tags`,
          paddingTopMm: 1.4,
          payload: { kind: 'tags', tags },
        })
      }
      return
    }

    splitLines(section.text).forEach((line, lineIndex) => {
      const bulleted = isBulletLine(line)
      blocks.push({
        key: `${sectionKey}-line-${lineIndex}`,
        // export.go 的正文首行前空 1.4mm，其余行各自有 0.8mm 行上间距
        paddingTopMm: lineIndex === 0 ? 1.4 : 0.8,
        payload: { kind: 'paragraph', text: bulleted ? stripBullet(line) : line, bulleted },
      })
    })
  })

  return blocks
}

/**
 * 把已经量好高度的块按页装箱。
 * height 与 contentHeight 使用同一单位（组件里是 px）。
 * keepWithNext 的块会与下一块绑成一个不可拆单元，避免分区标题单独落在页尾。
 * 单元高于整页时单独占一页，保证循环一定推进。
 */
export function paginateBlocks(
  blocks: { height: number; keepWithNext?: boolean }[],
  contentHeight: number,
): number[][] {
  const pages: number[][] = []
  if (blocks.length === 0) return pages

  const limit = Math.max(0, contentHeight)
  let page: number[] = []
  let used = 0
  let cursor = 0

  while (cursor < blocks.length) {
    let end = cursor + 1
    while (end < blocks.length && blocks[end - 1].keepWithNext) end += 1

    const unit = blocks.slice(cursor, end)
    const unitHeight = unit.reduce((sum, block) => sum + Math.max(0, block.height), 0)

    if (page.length > 0 && used + unitHeight > limit) {
      pages.push(page)
      page = []
      used = 0
    }

    if (unitHeight > limit && page.length === 0) {
      pages.push(unit.map((_, offset) => cursor + offset))
      cursor = end
      continue
    }

    unit.forEach((_, offset) => page.push(cursor + offset))
    used += unitHeight
    cursor = end
  }

  if (page.length > 0) pages.push(page)
  return pages
}

function BlockBody({ payload }: { payload: BlockPayload }) {
  switch (payload.kind) {
    case 'header':
      return (
        <div>
          <h1 style={{ ...bodyText, fontSize: '19pt', fontWeight: 700, lineHeight: 1.25 }}>
            {payload.name}
          </h1>
          {payload.meta.length > 0 && (
            <p
              style={{
                ...bodyText,
                marginTop: '1.4mm',
                fontSize: '9pt',
                color: MUTED,
                lineHeight: 1.4,
                whiteSpace: 'pre-wrap',
              }}
            >
              {payload.meta.join('   ·   ')}
            </p>
          )}
        </div>
      )

    case 'sectionTitle':
      return (
        <div>
          <h2 style={{ ...bodyText, fontSize: '10.4pt', fontWeight: 700, lineHeight: 1.35 }}>
            {payload.label}
          </h2>
          <div aria-hidden="true" style={{ marginTop: '1.6mm', borderTop: `0.22pt solid ${RULE}` }} />
        </div>
      )

    case 'field':
      return (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '25% 1fr',
            columnGap: '2mm',
            alignItems: 'baseline',
          }}
        >
          {payload.label && (
            <span style={{ ...bodyText, fontSize: '9pt', color: MUTED }}>{payload.label}</span>
          )}
          <span
            style={{
              ...bodyText,
              fontSize: '9.2pt',
              gridColumn: payload.label ? undefined : '1 / -1',
            }}
          >
            {payload.value}
          </span>
        </div>
      )

    case 'entryHeader':
      return (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '3mm' }}>
          {payload.title && (
            <span style={{ ...bodyText, minWidth: 0, fontSize: '9.8pt', fontWeight: 700 }}>
              {payload.title}
            </span>
          )}
          {payload.period && (
            <span
              style={{
                ...bodyText,
                marginLeft: 'auto',
                flexShrink: 0,
                fontSize: '8.6pt',
                color: MUTED,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {payload.period}
            </span>
          )}
        </div>
      )

    case 'entrySubtitle':
      return <p style={{ ...bodyText, fontSize: '9pt', color: MUTED }}>{payload.subtitle}</p>

    case 'bullet':
      return (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '2mm' }}>
          <span
            aria-hidden="true"
            style={{ ...bodyText, width: '4mm', flexShrink: 0, fontSize: '9.2pt', color: MUTED }}
          >
            •
          </span>
          <span style={{ ...bodyText, flex: 1, minWidth: 0, fontSize: '9.2pt' }}>{payload.text}</span>
        </div>
      )

    case 'tags':
      return (
        <p style={{ ...bodyText, fontSize: '9.2pt', paddingBottom: '0.8mm', whiteSpace: 'pre-wrap' }}>
          {payload.tags.join('   ·   ')}
        </p>
      )

    case 'paragraph':
      if (payload.bulleted) {
        return (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '2mm' }}>
            <span
              aria-hidden="true"
              style={{ ...bodyText, width: '4mm', flexShrink: 0, fontSize: '9.2pt', color: MUTED }}
            >
              •
            </span>
            <span style={{ ...bodyText, flex: 1, minWidth: 0, fontSize: '9.2pt' }}>{payload.text}</span>
          </div>
        )
      }
      return (
        <p style={{ ...bodyText, fontSize: '9.2pt', whiteSpace: 'pre-wrap', paddingBottom: '0.8mm' }}>
          {payload.text}
        </p>
      )
  }
}

export default function PaperPreview({ doc, zoom }: PaperPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [fitScale, setFitScale] = useState(1)
  const [heights, setHeights] = useState<number[]>([])

  const blocks = useMemo(() => buildBlocks(doc), [doc])
  const hasContent = useMemo(
    () => doc.name.trim() !== '' || doc.sections.some(sectionHasContent),
    [doc],
  )

  // 隐藏层离屏渲染全部块，用真实排版高度分页；字号/行高/换行都走浏览器，避免手算误差
  useLayoutEffect(() => {
    const layer = measureRef.current
    if (!layer) return

    let cancelled = false
    const measure = () => {
      if (cancelled) return
      const nodes = layer.querySelectorAll<HTMLElement>('[data-paper-block]')
      const next = Array.from(nodes, (node) => node.getBoundingClientRect().height)
      setHeights((prev) =>
        prev.length === next.length && prev.every((height, index) => Math.abs(height - next[index]) < 0.01)
          ? prev
          : next,
      )
    }

    // 首次（还没有任何测量结果）必须同步量，否则会先闪一帧空白纸；
    // 之后每次输入都会重建块，量高度要强制整层 layout，长简历下按 90ms 去抖，
    // 让打字保持跟手（分页结果短暂落后于文字是可以接受的）。
    let timer: ReturnType<typeof setTimeout> | undefined
    if (heights.length === 0) {
      measure()
    } else {
      timer = setTimeout(measure, 90)
    }

    // 字体加载、容器从隐藏变为可见都会改变块高，用 ResizeObserver 补一次测量
    const observer = new ResizeObserver(measure)
    observer.observe(layer)
    if (document.fonts) {
      document.fonts.ready.then(measure).catch(() => {})
    }

    return () => {
      cancelled = true
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [blocks])

  // fit 只看容器宽度，上限 100%；固定倍率由调用方直接给，不参与自动计算
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return

    const update = () => {
      const width = container.clientWidth
      if (width <= 0) return
      const next = Math.min(1, width / PAGE_WIDTH_PX)
      setFitScale((prev) => (Math.abs(prev - next) < 0.001 ? prev : next))
    }

    update()
    const observer = new ResizeObserver(update)
    observer.observe(container)
    return () => observer.disconnect()
  }, [hasContent])

  if (!hasContent) {
    return (
      <p className="px-2 py-16 text-center" style={{ fontFamily: PAPER_FONT, fontSize: '9.5pt', color: MUTED }}>
        左侧填写内容后，这里会显示分页预览
      </p>
    )
  }

  const scale = zoom === 'fit' ? fitScale : zoom
  const pages =
    heights.length === blocks.length
      ? paginateBlocks(
          blocks.map((block, index) => ({
            height: heights[index],
            keepWithNext: block.keepWithNext,
          })),
          CONTENT_HEIGHT_PX,
        )
      : []

  const totalHeightMm =
    pages.length > 0
      ? pages.length * (PAGE.heightMm + PAGE_CAPTION_MM) + (pages.length - 1) * PAGE_GAP_MM
      : PAGE.heightMm + PAGE_CAPTION_MM

  return (
    <div ref={containerRef} className="w-full overflow-x-auto">
      <div
        ref={measureRef}
        aria-hidden="true"
        style={{
          position: 'fixed',
          top: 0,
          left: '-10000px',
          width: `${CONTENT_WIDTH_MM}mm`,
          visibility: 'hidden',
          pointerEvents: 'none',
          zIndex: -1,
        }}
      >
        {blocks.map((block) => (
          <div key={block.key} data-paper-block="" style={{ paddingTop: `${block.paddingTopMm}mm` }}>
            <BlockBody payload={block.payload} />
          </div>
        ))}
      </div>

      <div
        style={{
          position: 'relative',
          width: `${PAGE_WIDTH_PX * scale}px`,
          height: `${totalHeightMm * MM_TO_PX * scale}px`,
          margin: '0 auto',
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: `${PAGE_WIDTH_PX}px`,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: `${PAGE_GAP_MM}mm` }}>
            {pages.map((page, pageIndex) => (
              <div key={pageIndex}>
                <div
                  style={{
                    width: `${PAGE.widthMm}mm`,
                    height: `${PAGE.heightMm}mm`,
                    padding: `${PAGE.marginMm.top}mm ${PAGE.marginMm.right}mm ${PAGE.marginMm.bottom}mm ${PAGE.marginMm.left}mm`,
                    boxSizing: 'border-box',
                    backgroundColor: '#ffffff',
                    color: INK,
                    // 整页放不下的单块会单独占一页，超出纸张的部分按页边界裁掉
                    overflow: 'hidden',
                    boxShadow:
                      '0 1px 2px rgba(16,24,40,0.08), 0 12px 32px -12px rgba(16,24,40,0.28)',
                  }}
                >
                  {page.map((blockIndex, position) => (
                    <div
                      key={blocks[blockIndex].key}
                      style={{
                        paddingTop: position === 0 ? 0 : `${blocks[blockIndex].paddingTopMm}mm`,
                      }}
                    >
                      <BlockBody payload={blocks[blockIndex].payload} />
                    </div>
                  ))}
                </div>
                <div
                  style={{
                    paddingTop: '2mm',
                    textAlign: 'center',
                    fontFamily: PAPER_FONT,
                    fontSize: '9pt',
                    lineHeight: 1.4,
                    color: MUTED,
                  }}
                >
                  第 {pageIndex + 1} / {pages.length} 页
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
