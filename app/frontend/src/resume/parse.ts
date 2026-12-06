/**
 * 简历分区解析：把导入的纯文本（BOSS 在线简历、PDF、Markdown）还原成结构化区块。
 *
 * BOSS 页面上的「岗位 8-10K 深圳」「Vue.jsSpringBoot前端开发」这类字段在采集时被拍平，
 * 所以这里按日期区间、薪资、城市、脚本边界等特征重新切分，渲染层只吃结构化结果。
 */
import type {
  Resume as ResumeBinding,
  TemplateDoc,
  TemplateSection,
} from '../../bindings/jobdesk/internal/store/models'

export type SectionKind = 'fields' | 'entries' | 'tags' | 'text'

export interface FieldItem {
  id: string
  label: string
  value: string
}

export interface EntryItem {
  id: string
  title: string
  subtitle: string
  period: string
  bullets: string[]
}

export interface DocSection {
  key: string
  label: string
  kind: SectionKind
  fields: FieldItem[]
  entries: EntryItem[]
  tags: string[]
  text: string
}

export interface ResumeDoc {
  name: string
  phone: string
  email: string
  label: string
  sections: DocSection[]
}

export const SECTION_PRESETS: { key: string; label: string; kind: SectionKind }[] = [
  { key: 'expect', label: '求职期望', kind: 'fields' },
  { key: 'work', label: '工作经历', kind: 'entries' },
  { key: 'project', label: '项目经历', kind: 'entries' },
  { key: 'education', label: '教育经历', kind: 'entries' },
  { key: 'skills', label: '专业技能', kind: 'tags' },
  { key: 'summary', label: '自我评价', kind: 'text' },
]

const FIELD_SECTION_RE = /期望|意向|求职|目标/
const ENTRY_SECTION_RE = /工作|项目|经历|经验|实习|教育|学历|背景/
const TAG_SECTION_RE = /技能|技术栈|标签|证书|荣誉|奖项/

const BULLET_PREFIX_RE = /^[•·▪▸►◆●\-*–—]\s*/
const ORDERED_PREFIX_RE = /^\d{1,2}\s*[.、)）]\s*/

const PERIOD_RE =
  /^(?:19|20)\d{2}\s*(?:[.\-/年]\s*\d{1,2}\s*月?)?\s*(?:[-–—~～至到]|—)\s*(?:(?:19|20)\d{2}\s*(?:[.\-/年]\s*\d{1,2}\s*月?)?|至今|现在|今)$/

const SALARY_RE =
  /\d+(?:\.\d+)?\s*[-~～—]\s*\d+(?:\.\d+)?\s*[kK千万]|\d+(?:\.\d+)?\s*[kK]\s*(?:以上|以下|\+)?/

const JOB_TYPES = ['全职', '兼职', '实习', '远程', '线下', '弹性工作', '全职职位', '兼职职位']

const CITIES = [
  '北京', '上海', '广州', '深圳', '杭州', '成都', '武汉', '南京', '西安', '苏州',
  '天津', '重庆', '长沙', '郑州', '青岛', '合肥', '厦门', '福州', '济南', '大连',
  '东莞', '佛山', '珠海', '宁波', '无锡', '常州', '昆明', '南昌', '贵阳', '南宁',
  '太原', '石家庄', '沈阳', '长春', '哈尔滨', '兰州', '银川', '西宁', '乌鲁木齐',
  '呼和浩特', '海口', '三亚', '温州', '嘉兴', '中山', '惠州', '泉州', '烟台', '潍坊',
]

/** 常见连写技术词，避免按驼峰切开（JavaScript → Java + Script）。 */
const COMPOUND_WORDS = [
  'JavaScript', 'TypeScript', 'CoffeeScript', 'GitHub', 'GitLab', 'Gitee', 'MySQL',
  'PostgreSQL', 'MongoDB', 'NodeJS', 'Node.js', 'NextJS', 'Next.js', 'NuxtJS', 'VueJS',
  'SpringBoot', 'SpringCloud', 'SpringMVC', 'OpenResty', 'WebSocket', 'WebGL', 'WebRTC',
  'Webpack', 'VitePress', 'TailwindCSS', 'ReduxToolkit', 'ElementPlus', 'AntDesign',
  'ShadcnVue', 'VueRouter', 'PiniaStore', 'DockerCompose', 'Kubernetes',
]

export function splitLines(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

export function isBulletLine(line: string): boolean {
  return BULLET_PREFIX_RE.test(line) || ORDERED_PREFIX_RE.test(line)
}

export function stripBullet(line: string): string {
  return line.replace(BULLET_PREFIX_RE, '').replace(ORDERED_PREFIX_RE, '').trim()
}

export function isLabelLine(line: string): boolean {
  return /[:：]$/.test(line) && line.length <= 14
}

export function looksLikePeriod(line: string): boolean {
  const trimmed = line.replace(/\s+/g, ' ').trim()
  if (trimmed.length === 0 || trimmed.length > 32) return false
  return PERIOD_RE.test(trimmed)
}

function isHeaderish(line: string): boolean {
  if (!line || isBulletLine(line) || looksLikePeriod(line)) return false
  return line.length <= 48 && !/[。；;]$/.test(line)
}

export function parseEntries(text: string): EntryItem[] {
  const lines = splitLines(text)
  if (lines.length === 0) return []

  const anchors = lines.reduce<number[]>((acc, line, idx) => {
    if (looksLikePeriod(line)) acc.push(idx)
    return acc
  }, [])
  if (anchors.length === 0) return []

  const starts = anchors.map((anchor) => {
    if (anchor >= 2 && isHeaderish(lines[anchor - 1]) && isHeaderish(lines[anchor - 2])) return anchor - 2
    if (anchor >= 1 && isHeaderish(lines[anchor - 1])) return anchor - 1
    return anchor
  })

  const entries: EntryItem[] = []
  anchors.forEach((anchor, i) => {
    const start = starts[i]
    const end = i + 1 < starts.length ? starts[i + 1] : lines.length
    const header = lines.slice(start, anchor)
    const title = header[0] ?? ''
    const subtitle = header.slice(1).join(' · ')
    const bullets: string[] = []
    for (let idx = anchor + 1; idx < end; idx++) {
      const line = lines[idx]
      if (!line) continue
      bullets.push(isBulletLine(line) ? prettifyStackLine(stripBullet(line)) : prettifyStackLine(line))
    }
    entries.push({ id: nextItemId('entry'), title, subtitle, period: lines[anchor], bullets })
  })
  return entries
}

export function prettifyStackLine(line: string): string {
  const trimmed = line.trim()
  if (trimmed.length < 6 || trimmed.length > 120) return trimmed
  if (/[。！？；，,;!?、]/.test(trimmed)) return trimmed
  if (/\s/.test(trimmed) || isLabelLine(trimmed) || trimmed.startsWith('http')) return trimmed

  // 只有出现一长串 ASCII（典型技术栈）才认为是粘连行，避免把「负责Vue3项目」拆开
  const asciiRuns = trimmed.match(/[A-Za-z0-9._+#/-]+/g) ?? []
  const longest = asciiRuns.reduce((max, run) => Math.max(max, run.length), 0)
  if (longest < 10) return trimmed

  const tokens = splitGluedToken(trimmed).map((piece) => piece.trim()).filter(Boolean)
  if (tokens.length < 2 || tokens.some((token) => token.length < 2)) return trimmed
  return tokens.join(' · ')
}

const CJK_TECH_WORDS = [
  '前端开发', '后端开发', '全栈开发', '移动端开发', '小程序开发', '游戏开发', '嵌入式开发', '服务端开发',
  '架构设计', '系统设计', '技术选型', '性能优化', '工程化', '组件化', '模块化', '自动化测试', '持续集成',
  '微服务', '分布式', '高并发', '高可用', '中间件', '消息队列', '数据库', '搜索引擎', '云原生', '容器化',
  '监控告警', '服务治理', '权限管理', '日志', '报表', '国际化', '多语言', '多币种', '订单', '库存',
  '结算', '风控', '推荐', '搜索', '用户增长', '广告投放', '跨境', '电商', '直播', '音视频', '可视化',
  '低代码', '爬虫', '逆向', '加密', '网关', '鉴权', '安全', '支付', '数据开发', '数据分析', '算法',
  '测试', '运维', '产品', '设计', '项目管理', '团队管理', '技术管理',
]

function splitCjkRun(run: string): string[] {
  const out: string[] = []
  let buffer = ''
  let matched = false
  for (let i = 0; i < run.length; ) {
    const hit = CJK_TECH_WORDS.find((word) => run.startsWith(word, i))
    if (hit) {
      if (buffer) {
        out.push(buffer)
        buffer = ''
      }
      out.push(hit)
      matched = true
      i += hit.length
      continue
    }
    buffer += run[i]
    i += 1
  }
  if (buffer) out.push(buffer)
  return matched ? out.filter(Boolean) : [run]
}

export function parseTags(text: string): string[] {
  const raw = text
    .replace(/\r\n?/g, '\n')
    .split(/[\n,，、;；|｜·•]+/)
    .flatMap((part) => part.split(/\s{2,}/))
    .map((part) => part.trim())
    .filter(Boolean)
  const out: string[] = []
  for (const token of raw) {
    for (const piece of splitGluedToken(token)) {
      const cleaned = piece.replace(/^[•·▪▸►◆●\-\s]+|[•·▪▸►◆●\-\s]+$/g, '')
      if (cleaned) out.push(cleaned)
    }
  }
  return dedupe(out)
}

function splitGluedToken(token: string): string[] {
  const pieces: string[] = []
  let rest = token
  const push = (piece: string) => {
    if (!piece) return
    if (CJK_CHAR_RE.test(piece) && /^[\u2e80-\u9fff\uff00-\uffef]+$/.test(piece) && piece.length > 6) {
      pieces.push(...splitCjkRun(piece))
      return
    }
    pieces.push(piece)
  }
  // 先吃掉已知连写技术词，避免驼峰误切
  while (rest) {
    const hit = COMPOUND_WORDS.find((word) => rest.startsWith(word))
    if (hit) {
      push(hit)
      rest = rest.slice(hit.length)
      continue
    }
    const boundary = findBoundary(rest)
    if (boundary <= 0) {
      push(rest)
      break
    }
    push(rest.slice(0, boundary))
    rest = rest.slice(boundary)
  }
  return pieces
}

const CJK_CHAR_RE = /[\u2e80-\u2fdf\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/

function findBoundary(token: string): number {
  // 驼峰只在长串里切：短词（SpringBoot / TypeScript / OpenResty）本身就是完整技术名
  const allowCamel = token.length > 12
  for (let i = 1; i < token.length; i++) {
    const prev = token[i - 1]
    const cur = token[i]
    const prevCjk = CJK_CHAR_RE.test(prev)
    const curCjk = CJK_CHAR_RE.test(cur)
    if (prevCjk !== curCjk) return i
    if (allowCamel && /[a-z0-9)\]]/.test(prev) && /[A-Z]/.test(cur)) return i
  }
  return -1
}

function dedupe(list: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

export function parseExpectation(text: string): FieldItem[] {
  const lines = splitLines(text)
  const fields: FieldItem[] = []
  for (const line of lines) {
    const compact = line.replace(/\s+/g, ' ').trim()
    const bare = compact.replace(/[：:]$/, '')
    if (JOB_TYPES.includes(bare)) {
      fields.push(newField('求职类型', bare.replace(/(职位|工作)$/, '')))
      continue
    }

    let rest = compact
    let salary = ''
    const salaryMatch = rest.match(SALARY_RE)
    if (salaryMatch) {
      salary = salaryMatch[0].replace(/\s+/g, '')
      rest = rest.replace(salaryMatch[0], ' ')
    }

    let city = ''
    for (const candidate of CITIES) {
      if (rest.trim().endsWith(candidate)) {
        city = candidate
        rest = rest.trim().slice(0, -candidate.length)
        break
      }
    }

    const title = rest.replace(/\s+/g, ' ').replace(/^[·｜|\-—\s]+|[·｜|\-—\s]+$/g, '').trim()
    if (!title && !salary && !city) continue
    if (title) fields.push(newField('岗位', title))
    if (salary) fields.push(newField('薪资', salary))
    if (city) fields.push(newField('城市', city))
  }
  return fields
}

export function inferKind(key: string, label: string, text: string): SectionKind {
  const haystack = `${key} ${label}`
  if (FIELD_SECTION_RE.test(haystack)) return 'fields'
  if (TAG_SECTION_RE.test(haystack)) {
    // 带项目符号的技能分区是「分类 + 技术栈 + 说明」的段落，硬拆成标签会丢语义
    const bulleted = splitLines(text).some((line) => isBulletLine(line) || /[:：]/.test(line))
    return bulleted ? 'text' : 'tags'
  }
  if (ENTRY_SECTION_RE.test(haystack)) {
    return looksLikePeriod(splitLines(text)[0] ?? '') || parseEntries(text).length > 0 ? 'entries' : 'text'
  }
  const lines = splitLines(text)
  if (lines.length > 0 && lines.filter((line) => looksLikePeriod(line)).length > 0) return 'entries'
  return 'text'
}

export function sectionFromRaw(key: string, label: string, text: string): DocSection {
  const kind = inferKind(key, label, text)
  const base: DocSection = {
    key,
    label,
    kind,
    fields: [],
    entries: [],
    tags: [],
    text: '',
  }
  switch (kind) {
    case 'fields': {
      const fields = parseExpectation(text)
      if (fields.length > 0) return { ...base, fields }
      return { ...base, kind: 'text', text }
    }
    case 'entries': {
      const entries = parseEntries(text)
      if (entries.length > 0) return { ...base, entries }
      return { ...base, kind: 'text', text }
    }
    case 'tags': {
      const tags = parseTags(text)
      if (tags.length > 0) return { ...base, tags }
      return { ...base, kind: 'text', text }
    }
    default:
      return { ...base, kind: 'text', text }
  }
}

export function sectionFromBinding(section: TemplateSection): DocSection {
  const kind: SectionKind =
    section.kind === 'fields' || section.kind === 'entries' || section.kind === 'tags' || section.kind === 'text'
      ? section.kind
      : 'text'
  return {
    key: section.key,
    label: section.label,
    kind,
    fields: (section.fields ?? []).map((f) => ({
      id: f.id || nextItemId('field'),
      label: f.label,
      value: f.value,
    })),
    entries: (section.entries ?? []).map((e) => ({
      id: e.id || nextItemId('entry'),
      title: e.title,
      subtitle: e.subtitle,
      period: e.period,
      bullets: e.bullets ?? [],
    })),
    tags: section.tags ?? [],
    text: section.text,
  }
}

export function docFromBinding(doc: TemplateDoc | null): ResumeDoc {
  if (!doc) return emptyDoc()
  return {
    name: doc.name ?? '',
    phone: doc.phone ?? '',
    email: doc.email ?? '',
    label: doc.label ?? '',
    sections: (doc.sections ?? []).map(sectionFromBinding),
  }
}

export function docToBinding(doc: ResumeDoc): TemplateDoc {
  return {
    name: doc.name,
    phone: doc.phone,
    email: doc.email,
    label: doc.label,
    sections: doc.sections.map((section) => ({
      key: section.key,
      label: section.label,
      kind: section.kind,
      fields: section.fields.map((field) => ({ id: field.id, label: field.label, value: field.value })),
      entries: section.entries.map((entry) => ({
        id: entry.id,
        title: entry.title,
        subtitle: entry.subtitle,
        period: entry.period,
        bullets: entry.bullets,
      })),
      tags: section.tags,
      text: section.text,
    })),
  }
}

export function docFromResume(resume: ResumeBinding): ResumeDoc {
  if (resume.doc) {
    const doc = docFromBinding(resume.doc)
    if (doc.sections.length > 0) {
      return { ...doc, name: doc.name || resume.name || '', phone: doc.phone || resume.phone || '', email: doc.email || resume.email || '' }
    }
  }
  const sections = (resume.sections ?? []).map((section) =>
    sectionFromRaw(section.key, section.label, section.text),
  )
  return {
    name: resume.name ?? '',
    phone: resume.phone ?? '',
    email: resume.email ?? '',
    label: resume.label ?? '',
    sections,
  }
}

export function emptyField(): FieldItem {
  return { id: nextItemId('field'), label: '', value: '' }
}

export function emptyEntry(): EntryItem {
  return { id: nextItemId('entry'), title: '', subtitle: '', period: '', bullets: [] }
}

export function emptySection(preset?: { key: string; label: string; kind: SectionKind }): DocSection {
  const base = preset ?? { key: `section-${Date.now().toString(36)}`, label: '自定义分区', kind: 'text' as SectionKind }
  return { key: base.key, label: base.label, kind: base.kind, fields: [], entries: [], tags: [], text: '' }
}

export function emptyDoc(): ResumeDoc {
  return { name: '', phone: '', email: '', label: '', sections: [] }
}

let sectionSeq = 0
export function nextSectionKey(base = 'section'): string {
  sectionSeq += 1
  return `${base}-${Date.now().toString(36)}-${sectionSeq}`
}

let itemSeq = 0
/** 字段 / 条目的稳定 id：带时间戳与前缀，避免和历史数据里后端补的 f1/e1 撞号。 */
export function nextItemId(prefix: 'field' | 'entry'): string {
  itemSeq += 1
  return `${prefix}-${Date.now().toString(36)}-${itemSeq}`
}

function newField(label: string, value: string): FieldItem {
  return { id: nextItemId('field'), label, value }
}

export function docHasContent(doc: ResumeDoc): boolean {
  if (doc.name.trim() || doc.label.trim()) return true
  return doc.sections.some(
    (section) =>
      section.text.trim() !== '' ||
      section.tags.length > 0 ||
      section.fields.some((f) => f.label || f.value) ||
      section.entries.some((e) => e.title || e.subtitle || e.period || e.bullets.length > 0),
  )
}
