import type { ToolActivity } from './types'

const TOOL_LABELS = {
  resume_style_get: '读取设计参数',
  resume_style_update: '调整设计参数',
  resume_template_apply: '套用模板',
  resume_design_save: '保存设计',
  resume_template_save: '存为我的模板',
  read: '读取资料',
  grep: '检索资料',
  find: '查找文件',
  ls: '浏览目录',
  bash: '执行命令',
} satisfies Record<string, string>

const STYLE_FIELD_LABELS = {
  nameAlign: '姓名对齐',
  nameSize: '姓名字号',
  fontSize: '正文字号',
  lineHeight: '行高',
  heading: '标题样式',
  entryLayout: '条目布局',
  entryAccent: '条目装饰',
  tags: '技能标签',
  bullet: '要点符号',
  metaSep: '元信息分隔',
  sectionGap: '分区间距',
  marginX: '左右边距',
  marginY: '上下边距',
  textColor: '正文色',
  mutedColor: '次要色',
  accentColor: '强调色',
} as const

type StyleFieldKey = keyof typeof STYLE_FIELD_LABELS

interface ToolArgs {
  templateId: string
  id: string
  title: string
  path: string
  file: string
  pattern: string
  query: string
  styleFields: string[]
}

function isStyleField(key: string): key is StyleFieldKey {
  return key in STYLE_FIELD_LABELS
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 在边界把模型给的任意参数解析成一个固定形状，下游不再碰 unknown。 */
function readArgs(value: unknown): ToolArgs {
  const out: ToolArgs = {
    templateId: '',
    id: '',
    title: '',
    path: '',
    file: '',
    pattern: '',
    query: '',
    styleFields: [],
  }
  if (!value || typeof value !== 'object') return out

  const source = value as {
    templateId?: unknown
    id?: unknown
    title?: unknown
    path?: unknown
    file?: unknown
    pattern?: unknown
    query?: unknown
    changes?: object
  }
  out.templateId = readText(source.templateId)
  out.id = readText(source.id)
  out.title = readText(source.title)
  out.path = readText(source.path)
  out.file = readText(source.file)
  out.pattern = readText(source.pattern)
  out.query = readText(source.query)

  const changes = source.changes && typeof source.changes === 'object' ? source.changes : value
  out.styleFields = Object.keys(changes).filter(isStyleField)
  return out
}

function clip(text: string, limit = 22): string | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const runes = Array.from(trimmed)
  return runes.length > limit ? `${runes.slice(0, limit).join('')}…` : trimmed
}

/** 把工具名 + 参数翻译成一句人话，用于聊天里的活动行。 */
/** pi 会把 MCP 工具命名为 mcp__<server>__<tool>，UI 里只展示短名。 */
function bareToolName(name: string): string {
  if (!name.startsWith('mcp__')) return name
  const index = name.lastIndexOf('__')
  return index >= 0 ? name.slice(index + 2) : name
}

function styleUpdateDetail(input: ToolArgs): string | undefined {
  if (input.styleFields.length === 0) return undefined
  const joined = input.styleFields
    .slice(0, 4)
    .map((key) => STYLE_FIELD_LABELS[key])
    .join('、')
  return input.styleFields.length > 4 ? `${joined} 等` : joined
}

function toolDetail(tool: string, input: ToolArgs): string | undefined {
  switch (tool) {
    case 'resume_style_update':
      return styleUpdateDetail(input)
    case 'resume_template_apply':
      return clip(input.templateId || input.id)
    case 'resume_template_save':
      return clip(input.title)
    case 'read':
      return clip(input.path || input.file)
    case 'grep':
      return clip(input.pattern || input.query)
    default:
      return undefined
  }
}

export function describeTool(name: string, args: unknown): { label: string; detail?: string } {
  const tool = bareToolName(name)
  const label = (TOOL_LABELS as Record<string, string>)[tool] ?? tool
  const detail = toolDetail(tool, readArgs(args))
  return detail ? { label, detail } : { label }
}

export function activityFromStart(id: string, name: string, args: unknown): ToolActivity {
  return { id, name, status: 'running', ...describeTool(name, args) }
}
