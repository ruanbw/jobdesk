/**
 * 简历模板样式契约。
 *
 * 字段名与取值和 Go 后端 `store.TemplateStyle` 一一对应，前端只负责把后端给的预设
 * 解析成安全的渲染参数（缺失/非法字段回落 classic，数值 clamp 到约定区间）。
 * 纸张永远是白底，颜色只作用在文字与装饰上。
 */

export type HeadingStyle = 'plain' | 'rule' | 'accentRule' | 'boxed'
export type EntryLayout = 'inline' | 'stacked'
export type EntryAccent = 'none' | 'rule' | 'band'
export type TagStyle = 'inline' | 'comma'
export type BulletStyle = 'dot' | 'dash'
export type MetaSep = 'dot' | 'pipe'

export interface TemplateStyle {
  nameAlign: 'left' | 'center'
  /** 姓名字号，pt，18~24 */
  nameSize: number
  /** 正文字号，pt，8.4~10.4；其余字号都由它派生 */
  fontSize: number
  /** 行高倍数，1.35~1.8 */
  lineHeight: number
  heading: HeadingStyle
  entryLayout: EntryLayout
  entryAccent: EntryAccent
  tags: TagStyle
  bullet: BulletStyle
  metaSep: MetaSep
  /** 分区之间的间距，mm，2.5~6.5 */
  sectionGap: number
  /** 左右页边距，mm，12~22 */
  marginX: number
  /** 上下页边距，mm，10~20 */
  marginY: number
  textColor: string
  mutedColor: string
  accentColor: string
}

/**
 * 与 Go 导出保持一致的派生字号增量（基准 fontSize）。
 * 分区标题 +1.2、条目标题 +0.6、副标题/字段标签/meta -0.2、时间 -0.6。
 */
export const DERIVED_FONT_STEPS = {
  sectionTitle: 1.2,
  entryTitle: 0.6,
  muted: -0.2,
  time: -0.6,
} as const

export interface DerivedFontSizes {
  name: number
  sectionTitle: number
  entryTitle: number
  muted: number
  time: number
  body: number
}

/** 默认值 = classic 模板。 */
export const DEFAULT_STYLE: TemplateStyle = {
  nameAlign: 'left',
  nameSize: 19,
  fontSize: 9.2,
  lineHeight: 1.55,
  heading: 'rule',
  entryLayout: 'inline',
  entryAccent: 'none',
  tags: 'inline',
  bullet: 'dot',
  metaSep: 'dot',
  sectionGap: 4.2,
  marginX: 16,
  marginY: 14,
  textColor: '#1f2328',
  mutedColor: '#6c727c',
  accentColor: '#1f2328',
}

export const HEADING_LABELS: Record<HeadingStyle, string> = {
  plain: '仅标题',
  rule: '细线',
  accentRule: '强调色 + 细线',
  boxed: '色块标题',
}

export const ENTRY_LAYOUT_LABELS: Record<EntryLayout, string> = {
  inline: '单行（时间右对齐）',
  stacked: '两行（时间在标题下）',
}

export const ENTRY_ACCENT_LABELS: Record<EntryAccent, string> = {
  none: '无',
  rule: '细分隔线',
  band: '标题底色',
}

export const TAG_LABELS: Record<TagStyle, string> = {
  inline: '圆点连排',
  comma: '顿号连排',
}

export const BULLET_LABELS: Record<BulletStyle, string> = {
  dot: '圆点',
  dash: '短横线',
}

export const META_SEP_LABELS: Record<MetaSep, string> = {
  dot: '圆点',
  pipe: '竖线',
}

const NAME_ALIGNS = ['left', 'center'] as const
const HEADING_STYLES = ['plain', 'rule', 'accentRule', 'boxed'] as const
const ENTRY_LAYOUTS = ['inline', 'stacked'] as const
const ENTRY_ACCENTS = ['none', 'rule', 'band'] as const
const TAG_STYLES = ['inline', 'comma'] as const
const BULLET_STYLES = ['dot', 'dash'] as const
const META_SEPS = ['dot', 'pipe'] as const

const RANGES = {
  nameSize: [18, 24],
  fontSize: [8.4, 10.4],
  lineHeight: [1.35, 1.8],
  sectionGap: [2.5, 6.5],
  marginX: [12, 22],
  marginY: [10, 20],
} as const

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback
}

function pickNumber(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  // 0 表示字段缺失（16 个数值字段的合法区间都不含 0），不能用它去 clamp 成最小值
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return fallback
  return Math.min(max, Math.max(min, value))
}

function pickColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim()) ? value.trim() : fallback
}

function roundPt(value: number): number {
  return Math.round(value * 100) / 100
}

/** 把后端可能不完整的样式解析成完整、可渲染的样式。
 * 入参用宽松类型：bindings 生成的枚举字段是 string 而非字面量联合，统一在这里校验 + 回落。 */
export type TemplateStyleInput = Partial<Record<keyof TemplateStyle, unknown>> | null | undefined

export function resolveStyle(partial?: TemplateStyleInput): TemplateStyle {
  const input = (partial ?? {}) as Record<string, unknown>
  return {
    nameAlign: pickEnum(input.nameAlign, NAME_ALIGNS, DEFAULT_STYLE.nameAlign),
    nameSize: pickNumber(input.nameSize, RANGES.nameSize, DEFAULT_STYLE.nameSize),
    fontSize: pickNumber(input.fontSize, RANGES.fontSize, DEFAULT_STYLE.fontSize),
    lineHeight: pickNumber(input.lineHeight, RANGES.lineHeight, DEFAULT_STYLE.lineHeight),
    heading: pickEnum(input.heading, HEADING_STYLES, DEFAULT_STYLE.heading),
    entryLayout: pickEnum(input.entryLayout, ENTRY_LAYOUTS, DEFAULT_STYLE.entryLayout),
    entryAccent: pickEnum(input.entryAccent, ENTRY_ACCENTS, DEFAULT_STYLE.entryAccent),
    tags: pickEnum(input.tags, TAG_STYLES, DEFAULT_STYLE.tags),
    bullet: pickEnum(input.bullet, BULLET_STYLES, DEFAULT_STYLE.bullet),
    metaSep: pickEnum(input.metaSep, META_SEPS, DEFAULT_STYLE.metaSep),
    sectionGap: pickNumber(input.sectionGap, RANGES.sectionGap, DEFAULT_STYLE.sectionGap),
    marginX: pickNumber(input.marginX, RANGES.marginX, DEFAULT_STYLE.marginX),
    marginY: pickNumber(input.marginY, RANGES.marginY, DEFAULT_STYLE.marginY),
    textColor: pickColor(input.textColor, DEFAULT_STYLE.textColor),
    mutedColor: pickColor(input.mutedColor, DEFAULT_STYLE.mutedColor),
    accentColor: pickColor(input.accentColor, DEFAULT_STYLE.accentColor),
  }
}

export function deriveFontSizes(style: TemplateStyle): DerivedFontSizes {
  const base = style.fontSize
  return {
    name: roundPt(style.nameSize),
    sectionTitle: roundPt(base + DERIVED_FONT_STEPS.sectionTitle),
    entryTitle: roundPt(base + DERIVED_FONT_STEPS.entryTitle),
    muted: roundPt(base + DERIVED_FONT_STEPS.muted),
    time: roundPt(base + DERIVED_FONT_STEPS.time),
    body: roundPt(base),
  }
}


/**
 * 版式常量：与 Go 的 store/style.go 里同名常量逐项对应，改一边必须同步另一边。
 * 预览和 PDF 各画一遍，只有这些数值一致时「所见即所得」才成立。
 */
export const PAPER_TOKENS = {
  /** 细线 = 次要色向白调和 75% */
  ruleTintRatio: 0.75,
  /** 标题底色 = 强调色向白调和 88% */
  bandTintRatio: 0.88,
  ruleThickness: '0.22pt',
  accentRuleThickness: '0.5mm',
  entryRuleThickness: '0.18mm',
  spacingBaseFontSize: 9.2,
  spacingBaseLineHeight: 1.55,
} as const

/** 把 #rrggbb 向白色调和（0 = 原色，1 = 纯白）；非法输入原样返回。 */
export function tintHex(hex: string, whiteRatio: number): string {
  if (hex.length !== 7 || !HEX_COLOR_RE.test(hex)) return hex
  const value = Number.parseInt(hex.slice(1), 16)
  const mix = (channel: number) => Math.round(channel * (1 - whiteRatio) + 255 * whiteRatio)
  const parts = [mix((value >> 16) & 0xff), mix((value >> 8) & 0xff), mix(value & 0xff)]
  return `#${parts.map((part) => part.toString(16).padStart(2, '0')).join('')}`
}

/** 结构间距的缩放系数，与 Go 的 TemplateStyle.SpacingUnit() 同一公式。 */
export function spacingUnit(style: TemplateStyle): number {
  return (
    (style.fontSize / PAPER_TOKENS.spacingBaseFontSize) *
    (style.lineHeight / PAPER_TOKENS.spacingBaseLineHeight)
  )
}
