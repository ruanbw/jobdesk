import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'

import type { DocSection, ResumeDoc } from './parse'
import { isBulletLine, splitLines, stripBullet } from './parse'
import {
  PAPER_TOKENS,
  deriveFontSizes,
  resolveStyle,
  spacingUnit,
  tintHex,
  type BulletStyle,
  type DerivedFontSizes,
  type MetaSep,
  type TagStyle,
  type TemplateStyle,
} from './style'

export interface PaperPreviewProps {
  doc: ResumeDoc
  style: TemplateStyle
  zoom: 'fit' | number
}

export const PAGE = {
  widthMm: 210,
  heightMm: 297,
} as const

const MM_TO_PX = 96 / 25.4
const PAGE_WIDTH_PX = PAGE.widthMm * MM_TO_PX

// 页码在纸外，高度 = 2mm 间距 + 9pt × 1.4 行高；占位高度要和实际排版一致，否则缩放后会留白/裁切
const PAGE_CAPTION_MM = 2 + 9 * 1.4 * (25.4 / 72)
const PAGE_GAP_MM = 8

const PAPER_FONT = '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'

const META_SEPARATORS: Record<MetaSep, string> = { dot: '   ·   ', pipe: '   |   ' }
const TAG_SEPARATORS: Record<TagStyle, string> = { inline: ' · ', comma: '、' }
const BULLET_MARKS: Record<BulletStyle, string> = { dot: '•', dash: '–' }

function baseText(style: TemplateStyle): CSSProperties {
  return {
    margin: 0,
    fontFamily: PAPER_FONT,
    color: style.textColor,
    lineHeight: style.lineHeight,
    overflowWrap: 'break-word',
  }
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

function buildBlocks(doc: ResumeDoc, style: TemplateStyle): PaperBlock[] {
  const blocks: PaperBlock[] = []
  const unit = spacingUnit(style)
  const gap = (mm: number) => mm * unit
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
      paddingTopMm: style.sectionGap,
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
          paddingTopMm: gap(0.8),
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
            paddingTopMm: entryIndex === 0 ? gap(0.6) : gap(3),
            keepWithNext: Boolean(subtitle || bullets.length > 0),
            payload: { kind: 'entryHeader', title, period },
          })
        }
        if (subtitle) {
          blocks.push({
            key: `${entryKey}-subtitle`,
            paddingTopMm: gap(0.5),
            payload: { kind: 'entrySubtitle', subtitle },
          })
        }
        bullets.forEach((bullet, bulletIndex) => {
          blocks.push({
            key: `${entryKey}-bullet-${bulletIndex}`,
            paddingTopMm: gap(0.8),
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
          paddingTopMm: gap(1.4),
          payload: { kind: 'tags', tags },
        })
      }
      return
    }

    // 超长单行（无换行粘贴几千字）先按词界切块：否则整块高过一页，分页只能独占一页，
    // 页面 overflow:hidden 会把超出部分静默裁掉。切块只改分页断点，内容不变。
    const chunkedLines: { text: string; bulleted: boolean }[] = []
    for (const line of splitLines(section.text)) {
      const bulleted = isBulletLine(line)
      const plain = bulleted ? stripBullet(line) : line
      if (plain.length <= 140) {
        chunkedLines.push({ text: plain, bulleted })
        continue
      }
      let rest = plain
      while (rest.length > 140) {
        let cut = rest.lastIndexOf(' ', 140)
        if (cut < 60) cut = rest.indexOf(' ', 140)
        if (cut < 0 || cut >= rest.length) cut = 140
        chunkedLines.push({ text: rest.slice(0, cut).trimEnd(), bulleted })
        rest = rest.slice(cut).trimStart()
      }
      if (rest) chunkedLines.push({ text: rest, bulleted })
    }
    chunkedLines.forEach((line, lineIndex) => {
      blocks.push({
        key: `${sectionKey}-line-${lineIndex}`,
        // export.go 的正文首行前空 1.4mm，其余行各自有 0.8mm 行上间距
        paddingTopMm: lineIndex === 0 ? gap(1.4) : gap(0.8),
        payload: { kind: 'paragraph', text: line.text, bulleted: line.bulleted },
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

interface BlockBodyProps {
  payload: BlockPayload
  style: TemplateStyle
  sizes: DerivedFontSizes
  unit: number
}

function BulletLine({
  text,
  style,
  sizes,
  unit,
}: {
  text: string
  style: TemplateStyle
  sizes: DerivedFontSizes
  unit: number
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: `${2 * unit}mm` }}>
      <span
        aria-hidden="true"
        style={{
          ...baseText(style),
          width: `${4 * unit}mm`,
          flexShrink: 0,
          fontSize: `${sizes.body}pt`,
          color: style.mutedColor,
        }}
      >
        {BULLET_MARKS[style.bullet]}
      </span>
      <span
        style={{
          ...baseText(style),
          flex: 1,
          minWidth: 0,
          fontSize: `${sizes.body}pt`,
        }}
      >
        {text}
      </span>
    </div>
  )
}

function EntryHeader({
  title,
  period,
  style,
  sizes,
  unit,
}: {
  title: string
  period: string
  style: TemplateStyle
  sizes: DerivedFontSizes
  unit: number
}) {
  const stacked = style.entryLayout === 'stacked'
  const band = style.entryAccent === 'band'
  // 与 PDF 一致：band 只铺标题行（PDF 里是标题那一行的 cell 底色），
  // 左右留 1.6mm 内边距，否则文字贴着色块边缘。
  const bandBox = band
    ? {
        backgroundColor: tintHex(style.accentColor, PAPER_TOKENS.bandTintRatio),
        paddingLeft: '1.6mm',
        paddingRight: '1.6mm',
      }
    : {}
  const header = (
    <div
      style={{
        display: 'flex',
        flexDirection: stacked ? 'column' : 'row',
        alignItems: stacked ? 'flex-start' : 'baseline',
        gap: stacked ? `${0.2 * unit}mm` : `${3 * unit}mm`,
        borderBottom:
          style.entryAccent === 'rule'
            ? `${PAPER_TOKENS.entryRuleThickness} solid ${tintHex(style.mutedColor, PAPER_TOKENS.ruleTintRatio)}`
            : undefined,
        paddingBottom: style.entryAccent === 'rule' ? `${0.5 * unit}mm` : undefined,
        ...(band && !stacked ? bandBox : {}),
      }}
    >
      {title && (
        <span
          style={{
            ...baseText(style),
            minWidth: 0,
            fontSize: `${sizes.entryTitle}pt`,
            fontWeight: 700,
            ...(band && stacked ? bandBox : {}),
          }}
        >
          {title}
        </span>
      )}
      {period && (
        <span
          style={{
            ...baseText(style),
            marginLeft: stacked ? undefined : 'auto',
            flexShrink: 0,
            fontSize: `${sizes.time}pt`,
            color: style.mutedColor,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {period}
        </span>
      )}
    </div>
  )

  return header
}

function SectionHeading({
  label,
  style,
  sizes,
  unit,
}: {
  label: string
  style: TemplateStyle
  sizes: DerivedFontSizes
  unit: number
}) {
  const titleStyle: CSSProperties = {
    ...baseText(style),
    fontSize: `${sizes.sectionTitle}pt`,
    fontWeight: 700,
  }

  if (style.heading === 'boxed') {
    return (
      <h2
        style={{
          ...titleStyle,
          color: '#ffffff',
          backgroundColor: style.accentColor,
          borderRadius: '0.8mm',
          padding: `${0.7 * unit}mm ${2 * unit}mm`,
        }}
      >
        {label}
      </h2>
    )
  }

  return (
    <div>
      <h2
        style={{
          ...titleStyle,
          color: style.heading === 'accentRule' ? style.accentColor : style.textColor,
        }}
      >
        {label}
      </h2>
      {style.heading !== 'plain' && (
        <div
          aria-hidden="true"
          style={{
            marginTop: `${1.6 * unit}mm`,
            borderTop:
              style.heading === 'accentRule'
                ? `${PAPER_TOKENS.accentRuleThickness} solid ${style.accentColor}`
                : `${PAPER_TOKENS.ruleThickness} solid ${tintHex(style.mutedColor, PAPER_TOKENS.ruleTintRatio)}`,
          }}
        />
      )}
    </div>
  )
}

function BlockBody({ payload, style, sizes, unit }: BlockBodyProps) {
  switch (payload.kind) {
    case 'header':
      return (
        <div>
          <h1
            style={{
              ...baseText(style),
              textAlign: style.nameAlign,
              fontSize: `${sizes.name}pt`,
              fontWeight: 700,
            }}
          >
            {payload.name}
          </h1>
          {payload.meta.length > 0 && (
            <p
              style={{
                ...baseText(style),
                marginTop: `${1.4 * unit}mm`,
                textAlign: style.nameAlign,
                fontSize: `${sizes.muted}pt`,
                color: style.mutedColor,
                whiteSpace: 'pre-wrap',
              }}
            >
              {payload.meta.join(META_SEPARATORS[style.metaSep])}
            </p>
          )}
        </div>
      )

    case 'sectionTitle':
      return <SectionHeading label={payload.label} style={style} sizes={sizes} unit={unit} />

    case 'field':
      return (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '25% 1fr',
            columnGap: 0,
            alignItems: 'baseline',
          }}
        >
          {payload.label && (
            <span style={{ ...baseText(style), fontSize: `${sizes.muted}pt`, color: style.mutedColor }}>
              {payload.label}
            </span>
          )}
          <span
            style={{
              ...baseText(style),
              fontSize: `${sizes.body}pt`,
              gridColumn: payload.label ? undefined : '1 / -1',
            }}
          >
            {payload.value}
          </span>
        </div>
      )

    case 'entryHeader':
      return (
        <EntryHeader
          title={payload.title}
          period={payload.period}
          style={style}
          sizes={sizes}
          unit={unit}
        />
      )

    case 'entrySubtitle':
      return (
        <p style={{ ...baseText(style), fontSize: `${sizes.muted}pt`, color: style.mutedColor }}>
          {payload.subtitle}
        </p>
      )

    case 'bullet':
      return <BulletLine text={payload.text} style={style} sizes={sizes} unit={unit} />

    case 'tags':
      return (
        <p
          style={{
            ...baseText(style),
            fontSize: `${sizes.body}pt`,
            paddingBottom: `${0.8 * unit}mm`,
            whiteSpace: 'pre-wrap',
          }}
        >
          {payload.tags.join(TAG_SEPARATORS[style.tags])}
        </p>
      )

    case 'paragraph':
      if (payload.bulleted) {
        return <BulletLine text={payload.text} style={style} sizes={sizes} unit={unit} />
      }
      return (
        <p
          style={{
            ...baseText(style),
            fontSize: `${sizes.body}pt`,
            whiteSpace: 'pre-wrap',
            paddingBottom: `${0.8 * unit}mm`,
          }}
        >
          {payload.text}
        </p>
      )
  }
}

export default function PaperPreview({ doc, style: styleProp, zoom }: PaperPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [fitScale, setFitScale] = useState(1)
  const [heights, setHeights] = useState<number[]>([])

  // 调用方可能直接传后端绑定里的样式（字段不全），这里再兜一次底
  const style = useMemo(() => resolveStyle(styleProp), [styleProp])
  const sizes = useMemo(() => deriveFontSizes(style), [style])
  const unit = useMemo(() => spacingUnit(style), [style])
  const blocks = useMemo(() => buildBlocks(doc, style), [doc, style])
  const hasContent = useMemo(
    () => doc.name.trim() !== '' || doc.sections.some(sectionHasContent),
    [doc],
  )

  const contentWidthMm = PAGE.widthMm - style.marginX * 2
  const contentHeightPx = (PAGE.heightMm - style.marginY * 2) * MM_TO_PX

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
    // 块数变化（新增要点/分区）时旧高度数组长度已对不上：同步量一次，
    // 否则去抖窗口里 pages 直接为空、预览整张空白闪烁。长度一致的常规输入才去抖。
    if (heights.length === 0 || heights.length !== blocks.length) {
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
      <p
        className="px-2 py-16 text-center"
        style={{ fontFamily: PAPER_FONT, fontSize: '9.5pt', color: style.mutedColor }}
      >
        左侧填写内容后，这里会显示分页预览
      </p>
    )
  }

  const scale = zoom === 'fit' ? fitScale : zoom
  // 高度未就绪（块数变化瞬间）沿用上一次分页，不渲染空页闪烁；同步测量兜底后这只是双保险
  const lastPagesRef = useRef<ReturnType<typeof paginateBlocks> | null>(null)
  const pages = (() => {
    if (heights.length === blocks.length) {
      const next = paginateBlocks(
        blocks.map((block, index) => ({
          height: heights[index],
          keepWithNext: block.keepWithNext,
        })),
        contentHeightPx,
      )
      lastPagesRef.current = next
      return next
    }
    return lastPagesRef.current ?? []
  })()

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
          width: `${contentWidthMm}mm`,
          visibility: 'hidden',
          pointerEvents: 'none',
          zIndex: -1,
        }}
      >
        {blocks.map((block) => (
          <div key={block.key} data-paper-block="" style={{ paddingTop: `${block.paddingTopMm}mm` }}>
            <BlockBody payload={block.payload} style={style} sizes={sizes} unit={unit} />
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
                    padding: `${style.marginY}mm ${style.marginX}mm`,
                    boxSizing: 'border-box',
                    backgroundColor: '#ffffff',
                    color: style.textColor,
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
                      <BlockBody
                        payload={blocks[blockIndex].payload}
                        style={style}
                        sizes={sizes}
                        unit={unit}
                      />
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
                    color: style.mutedColor,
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
