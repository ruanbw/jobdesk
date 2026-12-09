import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

import { Dialogs } from '@wailsio/runtime'

import { ReadAttachment } from '../../bindings/jobdesk/chatapi'
import type { ModelOption } from '../../bindings/jobdesk/internal/chat/models'
import type { Job } from '../../bindings/jobdesk/internal/store/models'
import ModelPicker from '../ModelPicker'
import { Button, cn } from '../ui'
import { IconFileText, IconPaperclip, IconSend, IconSlash, IconStop, IconX } from '../ui/icons'
import type { Attachment, JobRef, SlashCommand } from './types'

const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_ATTACHMENTS = 8
const MAX_TOTAL_BYTES = 32 * 1024 * 1024

// 与后端 extractAttachmentText 的支持集对齐：添加时就拦下不支持的类型，
// 而不是发送时才报错（那时草稿与附件都已被清掉）。图片/文本按声明类型，
// 其余按扩展名；魔数校验由后端做。
const TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.text', '.log', '.csv', '.tsv', '.json', '.jsonl',
  '.yaml', '.yml', '.toml', '.ini', '.conf', '.xml', '.html', '.htm', '.css', '.scss',
  '.js', '.jsx', '.ts', '.tsx', '.py', '.go', '.java', '.rb', '.rs', '.sh', '.sql',
])
const TEXT_MIME_TYPES = new Set([
  'application/json', 'application/xml', 'application/yaml', 'application/x-yaml',
  'application/javascript', 'application/typescript', 'application/x-sh', 'application/sql',
])

function isSupportedAttachment(name: string, mimeType: string): boolean {
  const mime = (mimeType || '').toLowerCase()
  if (mime.startsWith('image/') || mime.startsWith('text/')) return true
  if (TEXT_MIME_TYPES.has(mime)) return true
  const dot = name.lastIndexOf('.')
  if (dot < 0) return false
  const ext = name.slice(dot).toLowerCase()
  return ext === '.pdf' || ext === '.docx' || TEXT_EXTENSIONS.has(ext)
}

export interface ComposerModelProps {
  models: ModelOption[]
  modelKey: string
  levels: string[]
  thinking: string
  providerLabel: string
  disabled: boolean
  onModel: (key: string) => void
  onThinking: (level: string) => void
  onOpenSettings?: () => void
}

interface ComposerProps {
  draft: string
  onDraftChange: (value: string) => void
  /** 返回是否送达成功：失败时保留附件让用户重试，而不是静默吞掉 */
  onSend: (attachments: Attachment[]) => Promise<boolean>
  /** 内置斜杠命令（/new、/compact、/stop）的执行入口 */
  onCommand: (command: SlashCommand) => void
  onStop: () => void
  streaming: boolean
  textareaRef: RefObject<HTMLTextAreaElement>
  placeholder?: string
  compact?: boolean
  /** 输入框上方的上下文提示（已挂载简历 / 正在调整的模板等） */
  context?: ReactNode
  commands: SlashCommand[]
  model: ComposerModelProps
  /** 岗位库：输入 @ 时弹出的引用列表（为空则不启用 @ 选择器） */
  jobs?: Job[]
  /** 已经 @ 引用的岗位（chips） */
  mentions?: JobRef[]
  onAddMention?: (job: JobRef) => void
  onRemoveMention?: (id: string) => void
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  const mb = kb / 1024
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function newAttachmentId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 输入区：附件（点选 / 拖拽 / 粘贴）、斜杠命令菜单、模型选择器、Enter 发送。
 * 斜杠命令里 /new、/compact、/stop 是应用动作，其余（prompt 模板 / skills /
 * 扩展命令）补全成 `/name ` 后交给 pi 展开执行。
 */
export default function Composer({
  draft,
  onDraftChange,
  onSend,
  onCommand,
  onStop,
  streaming,
  textareaRef,
  placeholder = '输入问题，例如帮我分析这个岗位的核心要求…',
  compact = false,
  context,
  commands,
  model,
  jobs = [],
  mentions = [],
  onAddMention,
  onRemoveMention,
}: ComposerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [dragging, setDragging] = useState(false)
  const [hint, setHint] = useState('')
  const [menuHidden, setMenuHidden] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)

  // 只匹配「/」开头的单个命令 token；一旦开始写参数（有空格）就收起菜单
  const slash = useMemo(() => {
    const match = /^\/(\S*)$/.exec(draft)
    if (!match) return null
    const query = match[1].toLowerCase()
    const list = commands.filter((command) => {
      const haystack = `${command.name} ${command.description ?? ''} ${command.group ?? ''}`.toLowerCase()
      return haystack.includes(query)
    })
    return { query, list }
  }, [draft, commands])

  const menuOpen = Boolean(slash && !menuHidden && slash.list.length > 0)

  // 行尾的 @查询 会弹出岗位列表；一旦写完整句（后面有空格）就不再匹配
  const mention = useMemo(() => {
    if (!onAddMention || jobs.length === 0) return null
    const match = /(?:^|\s)@([^\s@]{0,20})$/.exec(draft)
    if (!match) return null
    const query = match[1].toLowerCase()
    const list = jobs
      .filter((job) => `${job.title} ${job.company} ${job.salary}`.toLowerCase().includes(query))
      .slice(0, 8)
    return { query, list }
  }, [draft, jobs, onAddMention])

  const mentionOpen = !menuOpen && Boolean(mention && !menuHidden && mention.list.length > 0)

  const chooseJob = (job: Job) => {
    if (!onAddMention) return
    onAddMention({ id: job.id, title: job.title || job.company || '未命名岗位', company: job.company })
    const next = draft.replace(/@([^\s@]*)$/, '').replace(/\s+$/, '')
    onDraftChange(next ? `${next} ` : '')
    setMenuHidden(true)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  useEffect(() => {
    setMenuHidden(false)
    setActiveIndex(0)
  }, [draft])

  useEffect(() => {
    if (!hint) return
    const timer = setTimeout(() => setHint(''), 4000)
    return () => clearTimeout(timer)
  }, [hint])

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return
    const accepted: Attachment[] = []
    let rejected = ''
    let acceptedBytes = 0
    for (const file of files) {
      if (accepted.length >= MAX_ATTACHMENTS) {
        rejected = `最多 ${MAX_ATTACHMENTS} 个附件，多余的已忽略`
        break
      }
      if (!isSupportedAttachment(file.name || 'attachment', file.type)) {
        rejected = `${file.name} 暂不支持（仅图片、PDF、Word 与文本），已跳过`
        continue
      }
      if (file.size > MAX_FILE_BYTES) {
        rejected = `${file.name} 超过 20 MB，已跳过`
        continue
      }
      if (acceptedBytes + file.size > MAX_TOTAL_BYTES) {
        rejected = '附件总量超过 32 MB，已跳过后面的文件'
        break
      }
      acceptedBytes += file.size
      try {
        const dataUrl = await readAsDataUrl(file)
        const data = dataUrl.slice(dataUrl.indexOf(',') + 1)
        const isImage = file.type.startsWith('image/')
        accepted.push({
          id: newAttachmentId(),
          name: file.name || 'attachment',
          mimeType: file.type,
          data,
          size: file.size,
          preview: isImage ? dataUrl : undefined,
        })
      } catch {
        rejected = `${file.name} 读取失败`
      }
    }
    if (accepted.length > 0) mergeAttachments(accepted)
    if (rejected) setHint(rejected)
  }

  // 基于最新状态的函数式更新：两次添加在途（大文件读取时又粘贴/拖拽）时，
  // 后完成者按闭包里旧 attachments 计算会把先完成者的批次整批覆盖。数量/字节预检也在 updater 内基于 prev 做
  const mergeAttachments = (incoming: Attachment[]) => {
    if (incoming.length === 0) return
    setAttachments((current) => {
      const room = Math.max(0, MAX_ATTACHMENTS - current.length)
      let keptBytes = current.reduce((sum, item) => sum + (item.size ?? 0), 0)
      const kept: Attachment[] = []
      for (const item of incoming) {
        if (kept.length >= room) break
        if (keptBytes + (item.size ?? 0) > MAX_TOTAL_BYTES) break
        kept.push(item)
        keptBytes += item.size ?? 0
      }
      if (kept.length < incoming.length) {
        setHint(`最多 ${MAX_ATTACHMENTS} 个附件、总计 32 MB，多余的已忽略`)
      }
      return kept.length > 0 ? [...current, ...kept] : current
    })
  }

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id))
  }

  // WKWebView 不支持 <input type="file">，桌面端走 Wails 原生选择器 + Go 读文件；
  // 原生接口不可用（例如浏览器里跑前端）时退回隐藏 input。
  const addPaths = async (paths: string[]) => {
    const accepted: Attachment[] = []
    let rejected = ''
    for (const path of paths) {
      try {
        const file = await ReadAttachment(path)
        if (!file) continue
        if (!isSupportedAttachment(file.name || path, file.mimeType ?? '')) {
          rejected = `${file.name} 暂不支持（仅图片、PDF、Word 与文本），已跳过`
          continue
        }
        const data = file.data ?? ''
        const size = Math.round((data.length * 3) / 4)
        if (size > MAX_FILE_BYTES) {
          rejected = `${file.name} 超过 20 MB，已跳过`
          continue
        }
        const mimeType = file.mimeType ?? ''
        accepted.push({
          id: newAttachmentId(),
          name: file.name,
          mimeType,
          data,
          size,
          preview: mimeType.startsWith('image/') ? `data:${mimeType};base64,${data}` : undefined,
        })
      } catch (err) {
        rejected = err instanceof Error ? err.message : String(err)
      }
    }
    mergeAttachments(accepted)
    if (rejected) setHint(rejected)
  }

  const pickFiles = async () => {
    try {
      const selected = await Dialogs.OpenFile({
        Title: '选择附件',
        AllowsMultipleSelection: true,
        CanChooseFiles: true,
        AllowsOtherFiletypes: true,
        Filters: [
          {
            DisplayName: '图片、PDF、Word、文本',
            Pattern: '*.png;*.jpg;*.jpeg;*.webp;*.gif;*.pdf;*.docx;*.md;*.txt;*.csv;*.json',
          },
        ],
      })
      const paths = Array.isArray(selected) ? selected : selected ? [selected] : []
      if (paths.length > 0) await addPaths(paths)
    } catch {
      fileInputRef.current?.click()
    }
  }

  const builtinOf = (text: string): SlashCommand | null => {
    const match = /^\/([a-zA-Z][\w-]*)\s*$/.exec(text)
    if (!match) return null
    const name = match[1].toLowerCase()
    return commands.find((command) => command.source === 'builtin' && command.name === name) ?? null
  }

  const submit = async (textOverride?: string) => {
    const text = (textOverride ?? draft).trim()
    const builtin = builtinOf(text)
    // 流式回复期间普通发送会被 useChat 拒绝：这里若仍清空附件，附件会被静默吞掉。
    // 内置命令（如 /stop）不受此限。
    if (!builtin && streaming) return
    if (builtin) {
      onDraftChange('')
      if (builtin.name === 'model') {
        setModelMenuOpen(true)
        return
      }
      onCommand(builtin)
      return
    }
    if (!text && attachments.length === 0) return
    // 附件只在发送成功后清：后端拒绝（魔数不符/PDF 解析失败等）时保留让用户换文件重试，草稿文本由 useChat 恢复
    const sent = await onSend(attachments)
    if (sent) {
      setAttachments([])
      setHint('')
    }
  }

  const choose = (command: SlashCommand) => {
    setMenuHidden(true)
    if (command.source === 'builtin') {
      if (command.name === 'model') {
        onDraftChange('')
        setModelMenuOpen(true)
        return
      }
      onDraftChange('')
      onCommand(command)
      return
    }
    // 资源命令：名字已输完就直接发；否则补一个空格，等用户写参数
    if (draft.trim() === `/${command.name}`) {
      submit(`/${command.name}`)
      return
    }
    onDraftChange(`/${command.name} `)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const canSend = draft.trim().length > 0 || attachments.length > 0 || mentions.length > 0

  return (
    <div className={cn('shrink-0', compact ? 'px-3.5 pb-3.5 pt-1' : 'px-6 pb-5 pt-2')}>
      {context}
      <div className="relative">
        {menuOpen && slash && (
          <div className="ui-popover absolute bottom-full left-0 right-0 z-30 mb-2 flex max-h-[300px] flex-col overflow-hidden rounded-xl p-1.5">
            <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-muted/85">
              <IconSlash size={12} />
              <span>斜杠命令</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {slash.list.map((command, index) => (
                <button
                  key={`${command.source}:${command.name}`}
                  type="button"
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => {
                    // 保住 textarea 焦点，避免点选时输入框失焦
                    event.preventDefault()
                    choose(command)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-100',
                    index === activeIndex ? 'bg-surface2 text-body' : 'text-body2',
                  )}
                >
                  <span className="shrink-0 font-mono text-[12.5px] text-accent">/{command.name}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{command.description}</span>
                  {command.group && (
                    <span className="shrink-0 rounded bg-surface2/80 px-1.5 py-0.5 text-[10.5px] text-muted">
                      {command.group}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {mentionOpen && mention && (
          <div className="ui-popover absolute bottom-full left-0 right-0 z-30 mb-2 flex max-h-[300px] flex-col overflow-hidden rounded-xl p-1.5">
            <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-muted/85">
              <span className="font-mono text-[12px] text-accent">@</span>
              <span>引用岗位</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {mention.list.map((job, index) => (
                <button
                  key={job.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    chooseJob(job)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-100',
                    index === activeIndex ? 'bg-surface2 text-body' : 'text-body2',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate text-[13px]">{job.title || job.url}</span>
                  <span className="min-w-0 max-w-[45%] shrink-0 truncate text-[11.5px] text-muted">
                    {job.company || '—'}
                  </span>
                  {job.salary && (
                    <span className="shrink-0 text-[11.5px] font-medium text-accent tabular-nums">{job.salary}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        <div
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) {
              event.preventDefault()
              setDragging(true)
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            // 必须 stopPropagation：外层简历页根节点也监听 drop 做导入，双响应会重复建版本
            event.preventDefault()
            event.stopPropagation()
            setDragging(false)
            void addFiles(Array.from(event.dataTransfer.files))
          }}
          className={cn(
            'flex w-full flex-col rounded-2xl bg-surface p-2.5 shadow-[var(--shadow-xs)] ring-1 transition-all duration-150 focus-within:bg-canvas focus-within:ring-2 focus-within:ring-accent/35',
            dragging ? 'bg-canvas ring-2 ring-accent/50' : 'ring-sheet-ring',
          )}
        >
          {(attachments.length > 0 || mentions.length > 0) && (
            <div className="mb-1.5 flex flex-wrap gap-1.5 px-1">
              {mentions.map((job) => (
                <span
                  key={job.id}
                  className="inline-flex max-w-[220px] items-center gap-1 rounded-lg bg-accent-soft py-1 pl-2 pr-1 text-[11.5px] text-accent"
                >
                  <span className="shrink-0 font-semibold">@</span>
                  <span className="min-w-0 truncate">{job.title}</span>
                  <button
                    type="button"
                    aria-label={`取消引用 ${job.title}`}
                    onClick={() => onRemoveMention?.(job.id)}
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-accent/80 transition-colors hover:bg-accent/15 hover:text-accent"
                  >
                    <IconX size={10} />
                  </button>
                </span>
              ))}
              {attachments.map((item) =>
                item.preview ? (
                  <div key={item.id} className="group/att relative h-14 w-14 overflow-hidden rounded-lg ring-1 ring-sheet-ring">
                    <img src={item.preview} alt={item.name} className="h-full w-full object-cover" />
                    <button
                      type="button"
                      aria-label={`移除附件 ${item.name}`}
                      onClick={() => removeAttachment(item.id)}
                      className="absolute right-0.5 top-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-black/55 text-white opacity-0 transition-opacity group-hover/att:opacity-100 focus-visible:opacity-100"
                    >
                      <IconX size={10} />
                    </button>
                  </div>
                ) : (
                  <span
                    key={item.id}
                    className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg bg-surface2/80 py-1 pl-2 pr-1 text-[11.5px] text-body2"
                  >
                    <IconFileText size={13} className="shrink-0 text-muted" />
                    <span className="min-w-0 truncate">{item.name}</span>
                    <span className="shrink-0 text-[10.5px] text-muted/80">{formatSize(item.size)}</span>
                    <button
                      type="button"
                      aria-label={`移除附件 ${item.name}`}
                      onClick={() => removeAttachment(item.id)}
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-surface-hover hover:text-body"
                    >
                      <IconX size={10} />
                    </button>
                  </span>
                ),
              )}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={draft}
            rows={2}
            className="max-h-[180px] min-h-[44px] w-full resize-none border-0 bg-transparent px-2 py-1 text-[14px] leading-relaxed text-body placeholder:text-muted/70 focus:outline-none"
            placeholder={placeholder}
            onChange={(event) => onDraftChange(event.target.value)}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files)
              if (files.length > 0) {
                event.preventDefault()
                event.stopPropagation()
                void addFiles(files)
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (menuOpen && slash) {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setActiveIndex((prev) => (prev + 1) % slash.list.length)
                  return
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setActiveIndex((prev) => (prev - 1 + slash.list.length) % slash.list.length)
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setMenuHidden(true)
                  return
                }
                if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                  event.preventDefault()
                  const command = slash.list[activeIndex] ?? slash.list[0]
                  if (command) choose(command)
                  return
                }
              }
              if (mentionOpen && mention) {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setActiveIndex((prev) => (prev + 1) % mention.list.length)
                  return
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setActiveIndex((prev) => (prev - 1 + mention.list.length) % mention.list.length)
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setMenuHidden(true)
                  return
                }
                if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                  event.preventDefault()
                  const job = mention.list[activeIndex] ?? mention.list[0]
                  if (job) chooseJob(job)
                  return
                }
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
            }}
          />

          <div className="mt-1 flex items-center justify-between gap-2 px-1 pt-1">
            <div className="flex min-w-0 items-center gap-1">
              <ModelPicker
                models={model.models}
                modelKey={model.modelKey}
                levels={model.levels}
                thinking={model.thinking}
                providerLabel={model.providerLabel}
                disabled={model.disabled}
                onModel={model.onModel}
                onThinking={model.onThinking}
                onOpenSettings={model.onOpenSettings}
                open={modelMenuOpen}
                onOpenChange={setModelMenuOpen}
                dense
              />
              <button
                type="button"
                onClick={() => void pickFiles()}
                title="添加附件（图片、PDF、Word、文本）"
                aria-label="添加附件"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface2 hover:text-body"
              >
                <IconPaperclip size={15} />
              </button>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[12px] text-muted/85">
                {hint || (compact ? '' : 'Enter 发送 · Shift+Enter 换行')}
              </span>
              {streaming ? (
                <Button size="sm" variant="danger" onClick={onStop}>
                  <IconStop size={13} />
                  停止
                </Button>
              ) : (
                <button
                  type="button"
                  aria-label="发送消息"
                  onClick={() => submit()}
                  disabled={!canSend}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-[13px] font-medium transition-all duration-150 active:scale-[0.97]',
                    canSend
                      ? 'bg-accent text-accent-fg shadow-[var(--shadow-xs)] hover:bg-accent-hover'
                      : 'bg-surface2 text-muted/60',
                  )}
                >
                  <IconSend size={14} />
                  <span>发送</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        accept="image/*,.pdf,.docx,.md,.markdown,.txt,.csv,.json,.yaml,.yml,.xml,.html,.js,.ts,.tsx,.py,.go,.java,.sh,.sql,.toml,.ini,.log"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          void addFiles(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
    </div>
  )
}
