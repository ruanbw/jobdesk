import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react'

import {
  DeleteResume,
  DeleteResumeTemplate,
  ExportResumePDF,
  ImportResume,
  OpenPath,
  Resumes,
  ResumeTemplates,
  ResumeTemplatePresets,
  SaveResumeDesign,
  SaveResumeTemplate,
  SaveResumeVersion,
  SetActiveResume,
} from '../bindings/jobdesk/dataservice'
import type {
  Resume as ResumeModel,
  ResumeTemplate,
  Section,
} from '../bindings/jobdesk/internal/store/models'
import { Badge, Button, ConfirmButton, EmptyState, Notice, SegmentedControl, cn } from './ui'
import { SidebarFrame } from './SidebarFrame'
import SelectMenu, { type MenuOption } from './ui/SelectMenu'
import ResumeEditor from './resume/ResumeEditor'
import SectionBody from './resume/SectionBody'
import TemplateGallery, { type TemplateCardData } from './resume/TemplateGallery'
import DesignPanel from './resume/DesignPanel'
import ChatPanel from './chat/ChatPanel'
import PaperPreview from './resume/paper'
import { SAMPLE_DOC } from './resume/sample'
import { DEFAULT_STYLE, resolveStyle, type TemplateStyle } from './resume/style'
import {
  SECTION_PRESETS,
  docFromResume,
  docToBinding,
  emptyDoc,
  emptySection,
  sectionFromBinding,
  sectionFromRaw,
  type DocSection,
  type ResumeDoc,
} from './resume/parse'
import {
  IconCheck,
  IconCompare,
  IconCopy,
  IconDownload,
  IconEdit,
  IconEye,
  IconFolderOpen,
  IconPlus,
  IconResume,
  IconSparkles,
  IconSwap,
  IconTrash,
  IconUpload,
  IconX,
} from './ui/icons'

const MAX_IMPORT_BYTES = 10 * 1024 * 1024 // 10MB
const ACCEPT_EXTS = ['.pdf', '.md', '.markdown', '.txt']

// 模板设计页的聊天面板开关：按窗口宽度不一定好看，所以记住用户上次的选择。
const DESIGN_CHAT_STORAGE_KEY = 'jobdesk:resume:design-chat'

function readDesignChatOpen(): boolean {
  try {
    return localStorage.getItem(DESIGN_CHAT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

interface ResumePageProps {
  activeResume: ResumeModel | null
  onActiveChange: (resume: ResumeModel | null) => void
}

type DiffKind = 'equal' | 'add' | 'remove'

interface DiffLine {
  kind: DiffKind
  text: string
}

interface SectionDiff {
  id: string
  label: string
  status: 'added' | 'removed' | 'changed' | 'unchanged'
  addedCount: number
  removedCount: number
  lines: DiffLine[]
}

function formatRelative(ts: number) {
  if (!ts) return '—'
  const diff = Date.now() - ts
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 2 * day) return '昨天'
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`
  return new Date(ts).toLocaleDateString()
}

function formatTime(ts: number) {
  if (!ts) return '—'
  return new Date(ts).toLocaleString()
}

function sourceMeta(source?: string): { tag: string; className: string } {
  switch ((source || 'boss').toLowerCase()) {
    case 'pdf':
      return { tag: 'PDF', className: 'bg-danger-soft text-danger' }
    case 'markdown':
      return { tag: 'MD', className: 'bg-accent-soft text-accent' }
    case 'text':
      return { tag: 'TXT', className: 'bg-surface2 text-body2' }
    default:
      return { tag: 'BOSS', className: 'bg-success-soft text-success' }
  }
}

// 行级 diff 前缀：+ 新增 / - 删除 / 空白行对齐
function diffSign(kind: DiffKind): string {
  if (kind === 'add') return '+'
  if (kind === 'remove') return '-'
  return ' '
}

function resumeDisplayTitle(r: ResumeModel): string {
  const label = r.label?.trim()
  if (label) return label
  if (r.name?.trim()) return r.name.trim()
  return (r.source || 'boss') === 'boss' ? 'BOSS 在线简历' : '本地简历'
}

function resumeToPlainText(r: ResumeModel): string {
  const parts: string[] = []
  if (r.name) parts.push(r.name)
  const contact = [r.phone, r.email].filter(Boolean).join(' · ')
  if (contact) parts.push(contact)
  if (parts.length > 0) parts.push('')
  if (r.sections && r.sections.length > 0) {
    parts.push(...r.sections.map((s) => `## ${s.label}\n${s.text}`))
  } else if (r.text) {
    parts.push(r.text)
  }
  return parts.join('\n')
}

function normalizedSections(r: ResumeModel): Section[] {
  if (r.sections && r.sections.length > 0) {
    return r.sections
  }
  if (r.text?.trim()) {
    return [{ key: 'content', label: '简历正文', text: r.text }]
  }
  return []
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!normalized) return []
  return normalized.split('\n')
}

function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText)
  const b = splitLines(newText)
  if (a.length === 0 && b.length === 0) return []
  if (a.length === 0) return b.map((text) => ({ kind: 'add', text }))
  if (b.length === 0) return a.map((text) => ({ kind: 'remove', text }))

  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++
  }

  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++
  }

  const head: DiffLine[] = a.slice(0, prefix).map((text) => ({ kind: 'equal', text }))
  const tail: DiffLine[] = suffix > 0 ? a.slice(a.length - suffix).map((text) => ({ kind: 'equal', text })) : []

  const midA = a.slice(prefix, a.length - suffix)
  const midB = b.slice(prefix, b.length - suffix)
  const m = midA.length
  const n = midB.length

  if (m === 0 && n === 0) return [...head, ...tail]
  if (m === 0) return [...head, ...midB.map((text) => ({ kind: 'add' as const, text })), ...tail]
  if (n === 0) return [...head, ...midA.map((text) => ({ kind: 'remove' as const, text })), ...tail]

  if (m * n > 250_000) {
    return [
      ...head,
      ...midA.map((text) => ({ kind: 'remove' as const, text })),
      ...midB.map((text) => ({ kind: 'add' as const, text })),
      ...tail,
    ]
  }

  const cols = n + 1
  const dp = new Uint32Array((m + 1) * cols)
  for (let i = m - 1; i >= 0; i--) {
    const rowOff = i * cols
    const nextRowOff = (i + 1) * cols
    for (let j = n - 1; j >= 0; j--) {
      if (midA[i] === midB[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1
      } else {
        const down = dp[nextRowOff + j]
        const right = dp[rowOff + j + 1]
        dp[rowOff + j] = down >= right ? down : right
      }
    }
  }

  const mid: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      mid.push({ kind: 'equal', text: midA[i] })
      i++
      j++
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      mid.push({ kind: 'remove', text: midA[i] })
      i++
    } else {
      mid.push({ kind: 'add', text: midB[j] })
      j++
    }
  }
  while (i < m) {
    mid.push({ kind: 'remove', text: midA[i++] })
  }
  while (j < n) {
    mid.push({ kind: 'add', text: midB[j++] })
  }

  return [...head, ...mid, ...tail]
}

function sectionMatchKey(s: Section): string {
  const label = s.label.trim().toLowerCase()
  if (label) return label
  return s.key.trim().toLowerCase()
}

function computeResumeDiff(base: ResumeModel, target: ResumeModel): SectionDiff[] {
  const baseSecs = normalizedSections(base)
  const targetSecs = normalizedSections(target)

  // 将基准版本按标题/键建立队列，兼容偶发重名分区
  const baseMap = new Map<string, Section[]>()
  for (const sec of baseSecs) {
    const k = sectionMatchKey(sec)
    const bucket = baseMap.get(k) ?? []
    bucket.push(sec)
    baseMap.set(k, bucket)
  }

  const consumedBase = new Set<Section>()
  const diffs: SectionDiff[] = []

  targetSecs.forEach((tSec, idx) => {
    const k = sectionMatchKey(tSec)
    const bucket = baseMap.get(k)
    const matched = bucket && bucket.length > 0 ? bucket.shift() : undefined
    if (matched) {
      consumedBase.add(matched)
      const lines = diffLines(matched.text, tSec.text)
      const addedCount = lines.filter((l) => l.kind === 'add').length
      const removedCount = lines.filter((l) => l.kind === 'remove').length
      diffs.push({
        id: `b-${idx}-${tSec.key}`,
        label: tSec.label || matched.label || '未命名分区',
        status: addedCount === 0 && removedCount === 0 ? 'unchanged' : 'changed',
        addedCount,
        removedCount,
        lines,
      })
    } else {
      const lines = diffLines('', tSec.text)
      diffs.push({
        id: `b-add-${idx}-${tSec.key}`,
        label: tSec.label || '新增分区',
        status: 'added',
        addedCount: lines.length,
        removedCount: 0,
        lines,
      })
    }
  })

  baseSecs.forEach((bSec, idx) => {
    if (consumedBase.has(bSec)) return
    const lines = diffLines(bSec.text, '')
    diffs.push({
      id: `a-rem-${idx}-${bSec.key}`,
      label: bSec.label || '已删除分区',
      status: 'removed',
      addedCount: 0,
      removedCount: lines.length,
      lines,
    })
  })

  return diffs
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

type EditorState = { target: 'resume'; doc: ResumeDoc; templateId: string; style: TemplateStyle }

export default function ResumePage({ activeResume, onActiveChange }: ResumePageProps) {
  const [resumes, setResumes] = useState<ResumeModel[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [activeSectionKey, setActiveSectionKey] = useState('')
  const [importing, setImporting] = useState(false)
  const [switchingId, setSwitchingId] = useState<number | null>(null)
  const [copiedId, setCopiedId] = useState('')
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)

  const [mode, setMode] = useState<'versions' | 'templates'>('versions')
  const [templates, setTemplates] = useState<ResumeTemplate[]>([])
  const [presets, setPresets] = useState<ResumeTemplate[]>([])
  const [templatesLoading, setTemplatesLoading] = useState(true)
  const [templatesView, setTemplatesView] = useState<'gallery' | 'design'>('gallery')
  const [designDraft, setDesignDraft] = useState<TemplateStyle | null>(null)
  // Agent 套用模板后前端暂存的模板归属：保存/套用成功前以它为准，避免保存时用旧 templateId + 新样式落库
  const [pendingTemplate, setPendingTemplate] = useState<{ id: string; title: string } | null>(null)
  // 每份简历各自保留未保存的设计草稿（切换简历不静默丢弃）
  const [draftsByResume, setDraftsByResume] = useState<Record<number, TemplateStyle>>({})
  const designDraftRef = useRef<TemplateStyle | null>(null)
  designDraftRef.current = designDraft
  const prevResumeIdRef = useRef<number | null>(null)
  const [savingDesign, setSavingDesign] = useState(false)
  // 「存为我的模板」防重复提交：连点/回车重复触发会以 id=0 每次新建一条同名模板
  const [savingTemplate, setSavingTemplate] = useState(false)
  const [namingTemplate, setNamingTemplate] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const editorRef = useRef<EditorState | null>(null)
  editorRef.current = editor
  const [editorDirty, setEditorDirty] = useState(false)
  const [confirmDiscardEditor, setConfirmDiscardEditor] = useState(false)
  const [saving, setSaving] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportedPath, setExportedPath] = useState('')

  const [compareMode, setCompareMode] = useState(false)
  const [baseId, setBaseId] = useState<number | null>(null)
  const [targetId, setTargetId] = useState<number | null>(null)
  const [onlyChanges, setOnlyChanges] = useState(false)
  const [detailView, setDetailView] = useState<'paper' | 'outline'>('paper')
  const [pendingApply, setPendingApply] = useState<TemplateCardData | null>(null)

  // 弹窗 Esc 关闭（与点取消同效），优先级：命名 > 套用确认 > 放弃确认
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (namingTemplate !== null) setNamingTemplate(null)
      else if (pendingApply) setPendingApply(null)
      else if (confirmDiscardEditor) setConfirmDiscardEditor(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [namingTemplate, pendingApply, confirmDiscardEditor])
  const [designChatOpen, setDesignChatOpen] = useState(readDesignChatOpen)

  const [dragging, setDragging] = useState(false)
  const dragDepthRef = useRef(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const showNotice = useCallback((kind: 'error' | 'ok', text: string) => {
    setNotice({ kind, text })
    clearTimeout(noticeTimerRef.current)
    if (kind === 'ok') {
      noticeTimerRef.current = setTimeout(() => {
        setNotice((prev) => (prev?.text === text ? null : prev))
      }, 4000)
    }
  }, [])

  const refreshList = useCallback(
    async (preferSelectId?: number | null) => {
      try {
        const list = (await Resumes()) ?? []
        setResumes(list)
        const active = list.find((r) => r.isActive) ?? list[0] ?? null
        onActiveChange(active)

        setSelectedId((prev) => {
          if (preferSelectId && list.some((r) => r.id === preferSelectId)) {
            return preferSelectId
          }
          if (prev && list.some((r) => r.id === prev)) {
            return prev
          }
          return active?.id ?? null
        })

        if (list.length < 2) {
          setCompareMode(false)
        }
      } catch (err) {
        showNotice('error', `加载简历版本失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        setLoading(false)
      }
    },
    [onActiveChange, showNotice],
  )

  const refreshTemplates = useCallback(async () => {
    try {
      const [list, builtin] = await Promise.all([ResumeTemplates(), ResumeTemplatePresets()])
      setTemplates(list ?? [])
      setPresets(builtin ?? [])
    } catch (err) {
      showNotice('error', `加载简历模板失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setTemplatesLoading(false)
    }
  }, [showNotice])

  useEffect(() => {
    void refreshTemplates()
  }, [refreshTemplates])

  useEffect(() => {
    void refreshList()
    return () => {
      clearTimeout(copyTimerRef.current)
      clearTimeout(noticeTimerRef.current)
    }
  }, [refreshList])

  const activeSignature = activeResume ? `${activeResume.id}:${activeResume.syncedAt}` : ''
  useEffect(() => {
    if (!activeSignature) return
    void refreshList()
  }, [activeSignature, refreshList])

  const hasExplicitActive = useMemo(() => resumes.some((r) => r.isActive), [resumes])
  const isItemActive = useCallback(
    (item: ResumeModel, index?: number) => {
      if (hasExplicitActive) return item.isActive
      if (typeof index === 'number') return index === 0
      return resumes[0]?.id === item.id
    },
    [hasExplicitActive, resumes],
  )

  const current = useMemo(() => {
    if (resumes.length === 0) return null
    return resumes.find((r) => r.id === selectedId) ?? resumes.find((r) => r.isActive) ?? resumes[0]
  }, [resumes, selectedId])

  // 换选中简历时把未保存草稿按简历存档并恢复目标简历的草稿：
  // 静默丢掉草稿（旧行为）与把 A 的改动存进 B 都不行，逐份保留、互不串扰。
  useEffect(() => {
    const prevId = prevResumeIdRef.current
    const curId = current?.id ?? null
    if (prevId !== null && curId !== null && prevId !== curId) {
      const stale = designDraftRef.current
      setDraftsByResume((prevMap) => {
        const next = { ...prevMap }
        if (stale) next[prevId] = stale
        else delete next[prevId]
        return next
      })
      setDesignDraft(draftsByResume[curId] ?? null)
      setPendingTemplate(null)
    }
    prevResumeIdRef.current = curId
    setPendingApply(null)
    // draftsByResume 只在切换瞬间读一次已提交值，故不进依赖（进依赖会让存档触发自身）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id])

  const viewSections = useMemo<DocSection[]>(() => {
    if (!current) return []
    const docSections = current.doc?.sections ?? []
    if (docSections.length > 0) return docSections.map(sectionFromBinding)
    return (current.sections ?? []).map((section) => sectionFromRaw(section.key, section.label, section.text))
  }, [current])

  // 模板 = 样式参数。内置来自后端 preset（key 为 preset:*），用户模板用数字 id 的字符串形式。
  const cardTemplates = useMemo<TemplateCardData[]>(() => {
    const builtin = presets.map((tpl) => ({
      id: tpl.key || String(tpl.id),
      title: tpl.title,
      style: resolveStyle(tpl.style),
      builtin: true,
    }))
    const mine = templates.map((tpl) => ({
      id: String(tpl.id),
      title: tpl.title,
      style: resolveStyle(tpl.style),
      builtin: false,
    }))
    return [...builtin, ...mine]
  }, [presets, templates])

  const currentStyle = useMemo(() => resolveStyle(current?.style ?? null), [current])
  const currentTemplateId = current?.templateId || 'preset:classic'
  const effectiveTemplateId = pendingTemplate?.id ?? currentTemplateId
  const currentTemplateTitle =
    cardTemplates.find((tpl) => tpl.id === effectiveTemplateId)?.title ??
    pendingTemplate?.title ??
    '自定义样式'
  const designStyle = designDraft ?? currentStyle

  // 设计工作区绑定：把当前草稿同步给聊天面板里的 Agent 工具。
  const designContext = useMemo(() => {
    if (mode !== 'templates' || templatesView !== 'design') return null
    return {
      resumeId: current?.id ?? null,
      resumeName: current ? resumeDisplayTitle(current) : '',
      templateId: effectiveTemplateId,
      templateTitle: currentTemplateTitle,
      style: designStyle,
      dirty: designDraft !== null,
    }
  }, [mode, templatesView, current, effectiveTemplateId, currentTemplateTitle, designStyle, designDraft])

  const applyAgentStyle = useCallback((design: unknown) => {
    const d = design as { style?: unknown; templateId?: string; templateTitle?: string } | null
    if (!d || !d.style) return
    setDesignDraft(resolveStyle(d.style as Partial<TemplateStyle>))
    if (typeof d.templateId === 'string' && d.templateId.trim() !== '') {
      setPendingTemplate({ id: d.templateId, title: typeof d.templateTitle === 'string' ? d.templateTitle : '' })
    }
  }, [])

  const handleAgentSaved = useCallback(() => {
    setDesignDraft(null)
    setPendingTemplate(null)
    // 已保存：归档里的同一草稿一并清掉，否则切走再回来会把已保存草稿复活成「未保存」
    if (current?.id != null) {
      const savedId = current.id
      setDraftsByResume((prevMap) => {
        if (!(savedId in prevMap)) return prevMap
        const next = { ...prevMap }
        delete next[savedId]
        return next
      })
    }
    void refreshList(current?.id ?? null)
    showNotice('ok', '助手已保存设计')
  }, [current?.id, refreshList, showNotice])

  const handleAgentTemplates = useCallback(() => {
    void refreshTemplates()
  }, [refreshTemplates])

  const toggleDesignChat = useCallback(() => {
    setDesignChatOpen((prev) => {
      const next = !prev
      try {
        localStorage.setItem(DESIGN_CHAT_STORAGE_KEY, next ? '1' : '0')
      } catch {
        // localStorage 不可用不影响使用
      }
      return next
    })
  }, [])

  const startBlankResume = () => {
    if (editorDirty) {
      showNotice('error', '当前编辑还未保存，请先保存或关闭编辑器')
      return
    }
    const doc: ResumeDoc = { ...emptyDoc(), sections: SECTION_PRESETS.map((preset) => emptySection(preset)) }
    const style = cardTemplates.find((tpl) => tpl.id === 'preset:classic')?.style ?? DEFAULT_STYLE
    setMode('versions')
    // 不预先落库：保存时由 SaveResumeVersion 新建版本，避免先存一条空简历
    setEditor({ target: 'resume', doc, templateId: 'preset:classic', style })
    setEditorDirty(false)
    setExportedPath('')
  }

  const goTemplates = (view: 'gallery' | 'design') => {
    if (editorDirty) {
      showNotice('error', '当前编辑还未保存，请先保存或关闭编辑器再切换')
      return
    }
    setEditor(null)
    setExportedPath('')
    setMode('templates')
    setTemplatesView(view)
    if (view === 'gallery' && current) {
      // 离开设计视图时把当前草稿归档；无草稿（已保存）则清掉旧归档，避免之后复活
      const live = designDraftRef.current
      const resumeId = current.id
      setDraftsByResume((prevMap) => {
        const next = { ...prevMap }
        if (live) next[resumeId] = live
        else delete next[resumeId]
        return next
      })
    }
    if (view === 'design' && current) {
      // 进入设计视图只恢复归档当无进行时草稿：已有 live 草稿时不要用归档覆盖它
      const resumeId = current.id
      setDesignDraft((prev) => prev ?? draftsByResume[resumeId] ?? null)
    }
  }

  const requestApplyTemplate = (tpl: TemplateCardData) => {
    if (!current) {
      showNotice('error', '先在左侧选一份简历，再套用模板')
      return
    }
    // 有没保存的设计改动时先问一句，避免点一下就丢掉调了半天的参数
    if (designDraft !== null) {
      setPendingApply(tpl)
      return
    }
    void applyTemplate(tpl)
  }

  const applyTemplate = async (tpl: TemplateCardData) => {
    if (!current) {
      showNotice('error', '先在左侧选一份简历，再套用模板')
      return
    }
    const draftSnapshot = designDraftRef.current
    const targetId = current.id
    setSavingDesign(true)
    try {
      await SaveResumeDesign(current.id, tpl.id, tpl.style)
      await refreshList(current.id)
      // 保存期间新改的草稿不能被成功回调无条件清掉：引用变了就保留它（此时草稿已与刚套用的模板分叉，未保存）
      if (designDraftRef.current === draftSnapshot) {
        setDesignDraft(null)
        setPendingTemplate(null)
        setDraftsByResume((prevMap) => {
          if (!(targetId in prevMap)) return prevMap
          const next = { ...prevMap }
          delete next[targetId]
          return next
        })
      }
      showNotice('ok', `已套用模板「${tpl.title}」，内容未动，只换了外观`)
    } catch (err) {
      showNotice('error', `套用模板失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSavingDesign(false)
    }
  }

  const saveDesign = async (): Promise<boolean> => {
    if (!current) {
      showNotice('error', '先在左侧选一份简历')
      return false
    }
    const draftSnapshot = designDraft
    const styleSnapshot = resolveStyle(draftSnapshot ?? currentStyle)
    const templateSnapshot = effectiveTemplateId
    const targetId = current.id
    setSavingDesign(true)
    try {
      await SaveResumeDesign(current.id, templateSnapshot, styleSnapshot)
      await refreshList(current.id)
      // 保存期间继续改了参数：新草稿引用已变，只清归档里等于快照的那份，不能把新改动连带丢弃
      if (designDraftRef.current === draftSnapshot) {
        setDesignDraft(null)
        setPendingTemplate(null)
        setDraftsByResume((prevMap) => {
          if (!(targetId in prevMap)) return prevMap
          const next = { ...prevMap }
          delete next[targetId]
          return next
        })
        showNotice('ok', '设计已保存')
      } else {
        showNotice('ok', '设计已保存到开始保存时的版本；期间的新修改尚未保存')
      }
      return true
    } catch (err) {
      showNotice('error', `保存设计失败：${err instanceof Error ? err.message : String(err)}`)
      return false
    } finally {
      setSavingDesign(false)
    }
  }

  const resetDesign = () => {
    const tpl = cardTemplates.find((item) => item.id === effectiveTemplateId)
    setDesignDraft(tpl ? tpl.style : DEFAULT_STYLE)
  }

  const saveAsTemplate = async (title: string) => {
    const name = title.trim()
    if (!name || savingTemplate) return
    setSavingTemplate(true)
    try {
      await SaveResumeTemplate({
        id: 0,
        title: name,
        style: resolveStyle(designDraft ?? currentStyle),
        doc: docToBinding(emptyDoc()),
        createdAt: 0,
        updatedAt: 0,
      })
      setNamingTemplate(null)
      await refreshTemplates()
      showNotice('ok', `已保存为模板「${name}」`)
    } catch (err) {
      showNotice('error', `保存模板失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSavingTemplate(false)
    }
  }

  const openResumeEditor = () => {
    if (!current) return
    if (editorDirty) {
      showNotice('error', '当前编辑还未保存，请先保存或关闭编辑器')
      return
    }
    setEditor({
      target: 'resume',
      doc: docFromResume(current),
      templateId: currentTemplateId,
      style: currentStyle,
    })
    setEditorDirty(false)
    setExportedPath('')
  }

  const updateEditorDoc = (doc: ResumeDoc) => {
    setEditor((prev) => (prev ? { ...prev, doc } : prev))
    setEditorDirty(true)
  }

  const updateEditorTemplate = (templateId: string) => {
    const tpl = cardTemplates.find((item) => item.id === templateId)
    if (!tpl) return
    setEditor((prev) => (prev ? { ...prev, templateId, style: tpl.style } : prev))
    setEditorDirty(true)
  }

  const closeEditor = () => {
    // 脏了先确认：给「放弃修改」出口，而不是只能保存（旧行为把误改也绑架成必须落库）
    if (editorDirty) {
      setConfirmDiscardEditor(true)
      return
    }
    setEditor(null)
    setEditorDirty(false)
    setExportedPath('')
  }

  const switchMode = (next: 'versions' | 'templates') => {
    if (next === mode) return
    if (editorDirty) {
      showNotice('error', '当前编辑还未保存，请先保存或关闭编辑器再切换')
      return
    }
    setEditor(null)
    setExportedPath('')
    setMode(next)
  }

  const saveEditor = async () => {
    if (!editor) return
    const snapshot = editor
    setSaving(true)
    try {
      const saved = await SaveResumeVersion(docToBinding(snapshot.doc), snapshot.templateId, snapshot.style)
      await refreshList(saved?.id ?? null)
      // 保存期间继续编辑过：编辑器对象已换新引用，不能无条件关掉把新改动丢弃
      if (editorRef.current === snapshot) {
        setEditor(null)
        setEditorDirty(false)
        setExportedPath('')
        showNotice('ok', '已保存为新的简历版本，并设为当前使用')
      } else {
        showNotice('ok', '已保存为开始保存时的快照；期间的新修改尚未保存')
      }
    } catch (err) {
      showNotice('error', `保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }

  const exportEditorPDF = async () => {
    if (!editor) return
    setExporting(true)
    try {
      const path = await ExportResumePDF(docToBinding(editor.doc), editor.style)
      setExportedPath(path)
      showNotice('ok', `已导出 PDF：${path}`)
    } catch (err) {
      showNotice('error', `导出 PDF 失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setExporting(false)
    }
  }

  const handleDeleteTemplate = async (tpl: ResumeTemplate) => {
    try {
      await DeleteResumeTemplate(tpl.id)
      await refreshTemplates()
      showNotice('ok', `已删除模板「${tpl.title}」`)
    } catch (err) {
      showNotice('error', `删除模板失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  useEffect(() => {
    if (!compareMode || resumes.length < 2) return
    const validTarget = targetId && resumes.some((r) => r.id === targetId) ? targetId : (current?.id ?? resumes[0].id)
    const validBase =
      baseId && baseId !== validTarget && resumes.some((r) => r.id === baseId)
        ? baseId
        : (resumes.find((r) => r.id !== validTarget)?.id ?? resumes[1].id)

    if (targetId !== validTarget) setTargetId(validTarget)
    if (baseId !== validBase) setBaseId(validBase)
  }, [compareMode, resumes, baseId, targetId, current])

  const baseResume = useMemo(() => resumes.find((r) => r.id === baseId) ?? null, [resumes, baseId])
  const targetResume = useMemo(() => resumes.find((r) => r.id === targetId) ?? null, [resumes, targetId])

  const sectionDiffs = useMemo(() => {
    if (!compareMode || !baseResume || !targetResume) return []
    return computeResumeDiff(baseResume, targetResume)
  }, [compareMode, baseResume, targetResume])

  const diffSummary = useMemo(() => {
    let added = 0
    let removed = 0
    let changedSections = 0
    for (const sec of sectionDiffs) {
      added += sec.addedCount
      removed += sec.removedCount
      if (sec.status !== 'unchanged') changedSections++
    }
    return { added, removed, changedSections }
  }, [sectionDiffs])

  const metaChanges = useMemo(() => {
    if (!compareMode || !baseResume || !targetResume) return []
    const items: { label: string; before: string; after: string }[] = []
    if ((baseResume.name || '') !== (targetResume.name || '')) {
      items.push({ label: '姓名', before: baseResume.name || '—', after: targetResume.name || '—' })
    }
    if ((baseResume.phone || '') !== (targetResume.phone || '')) {
      items.push({ label: '手机', before: baseResume.phone || '—', after: targetResume.phone || '—' })
    }
    if ((baseResume.email || '') !== (targetResume.email || '')) {
      items.push({ label: '邮箱', before: baseResume.email || '—', after: targetResume.email || '—' })
    }
    return items
  }, [compareMode, baseResume, targetResume])

  const versionMenuOptions = useMemo<MenuOption[]>(
    () =>
      resumes.map((r, idx) => ({
        value: String(r.id),
        label: resumeDisplayTitle(r),
        description: `${sourceMeta(r.source).tag} · ${formatRelative(r.syncedAt)}`,
        badge: isItemActive(r, idx) ? '当前' : undefined,
      })),
    [resumes, isItemActive],
  )

  const handleImportFile = useCallback(
    async (file: File) => {
      const lower = file.name.toLowerCase()
      const allowed = ACCEPT_EXTS.some((ext) => lower.endsWith(ext))
      if (!allowed) {
        showNotice('error', `暂不支持「${file.name}」，请选择 PDF (.pdf)、Markdown (.md) 或纯文本 (.txt) 简历。`)
        return
      }
      if (file.size === 0) {
        showNotice('error', `文件「${file.name}」为空。`)
        return
      }
      if (file.size > MAX_IMPORT_BYTES) {
        showNotice('error', `文件「${file.name}」超过 10MB 大小限制。`)
        return
      }

      setImporting(true)
      setNotice(null)
      try {
        const base64 = await readFileAsBase64(file)
        const created = await ImportResume(file.name, base64, '')
        if (!created) {
          throw new Error('后端未返回导入结果')
        }
        setCompareMode(false)
        await refreshList(created.id)
        showNotice('ok', `已导入「${resumeDisplayTitle(created)}」并设为当前使用简历`)
      } catch (err) {
        showNotice('error', `导入失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        setImporting(false)
      }
    },
    [refreshList, showNotice],
  )

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void handleImportFile(file)
  }

  const openFilePicker = () => {
    fileInputRef.current?.click()
  }

  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDragging(true)
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setDragging(false)
    }
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    dragDepthRef.current = 0
    setDragging(false)
    const file = event.dataTransfer?.files?.[0]
    if (file) void handleImportFile(file)
  }

  const handleSetActive = async (item: ResumeModel) => {
    setSwitchingId(item.id)
    try {
      await SetActiveResume(item.id)
      await refreshList(item.id)
      showNotice('ok', `已将「${resumeDisplayTitle(item)}」设为当前使用简历（用于打招呼语和 AI 对话）`)
    } catch (err) {
      showNotice('error', `切换当前简历失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSwitchingId(null)
    }
  }

  const handleDelete = async (item: ResumeModel) => {
    try {
      await DeleteResume(item.id)
      await refreshList()
      showNotice('ok', `已删除版本「${resumeDisplayTitle(item)}」`)
    } catch (err) {
      showNotice('error', `删除简历版本失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const copyResume = async (r: ResumeModel) => {
    try {
      await navigator.clipboard.writeText(resumeToPlainText(r))
      const key = `resume:${r.id}`
      setCopiedId(key)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedId((prev) => (prev === key ? '' : prev)), 1500)
    } catch (err) {
      showNotice('error', `复制失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const toggleCompareMode = () => {
    if (resumes.length < 2) return
    if (compareMode) {
      setCompareMode(false)
      return
    }
    const tId = current?.id ?? resumes[0].id
    const bId = resumes.find((r) => r.id !== tId)?.id ?? resumes[1].id
    setTargetId(tId)
    setBaseId(bId)
    setCompareMode(true)
  }

  const swapCompareVersions = () => {
    setBaseId(targetId)
    setTargetId(baseId)
  }

  const jumpToSection = (key: string) => {
    setActiveSectionKey(key)
    const el = document.getElementById(`resume-section-${key}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const visibleDiffs = onlyChanges ? sectionDiffs.filter((s) => s.status !== 'unchanged') : sectionDiffs

  return (
    <div
      className="relative flex min-h-0 flex-1"
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.md,.markdown,.txt"
        className="hidden"
        onChange={onFileInputChange}
      />

      {/* 拖拽文件浮层 */}
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-accent bg-canvas/90 backdrop-blur-xs">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <IconUpload size={22} />
          </div>
          <p className="text-[15px] font-semibold text-body">松开以导入简历</p>
          <p className="text-[12.5px] text-muted">支持 PDF、Markdown 与纯文本，最大 10MB</p>
        </div>
      )}

      {/* 左侧历史版本栏：贴窗口边 + 可拖宽，与右侧工作区之间留灰缝 */}
      <SidebarFrame ariaLabel={mode === 'versions' ? '简历版本' : '简历模板'}>
        <div className="h-[44px] shrink-0 [--wails-draggable:drag]" />

        <div className="flex h-9 shrink-0 items-center justify-between px-3">
          <div className="flex items-center gap-2">
            <h1 className="text-[14px] font-semibold text-body">{mode === 'versions' ? '简历版本' : '简历模板'}</h1>
            {(mode === 'versions' ? resumes.length : templates.length) > 0 && (
              <Badge tone="neutral">{mode === 'versions' ? resumes.length : templates.length}</Badge>
            )}
          </div>
        </div>

        <div className="px-2 pb-2">
          <SegmentedControl
            value={mode}
            options={[
              { value: 'versions' as const, label: '版本' },
              { value: 'templates' as const, label: '模板' },
            ]}
            onChange={switchMode}
            className="w-full"
          />
        </div>

        {/* 本地导入 / 新建空白简历 / 模板视图切换 */}
        <div className="flex flex-col gap-1.5 px-2 pb-2">
          {mode === 'versions' ? (
            <>
              <button
                type="button"
                disabled={importing}
                onClick={openFilePicker}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-chrome-subtle px-3 text-[13px] font-medium text-body transition-all hover:bg-chrome-hover active:scale-[0.99] disabled:opacity-50"
              >
                <IconUpload size={14} className="text-accent" />
                <span>{importing ? '正在解析导入…' : '导入本地简历'}</span>
              </button>
              <button
                type="button"
                onClick={startBlankResume}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-chrome-subtle px-3 text-[13px] font-medium text-body transition-all hover:bg-chrome-hover active:scale-[0.99]"
              >
                <IconPlus size={14} className="text-accent" />
                <span>新建空白简历</span>
              </button>
            </>
          ) : (
            <SegmentedControl
              value={templatesView}
              options={[
                { value: 'gallery' as const, label: '模板画廊' },
                { value: 'design' as const, label: '设计参数' },
              ]}
              onChange={(next) => goTemplates(next)}
              className="w-full"
            />
          )}
        </div>

        {/* 历史版本列表 */}
        {mode === 'versions' && (
        <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
          {!loading && resumes.length === 0 && (
            <li className="px-3 py-6 text-center text-[12.5px] leading-relaxed text-muted">
              暂无简历版本。可拖拽或导入本地 PDF / Markdown，或在 BOSS 直聘通过扩展同步在线简历。
            </li>
          )}

          {resumes.map((item, idx) => {
            const active = isItemActive(item, idx)
            const selected = !compareMode && current?.id === item.id
            const inCompare = compareMode && (item.id === baseId || item.id === targetId)
            const badge = sourceMeta(item.source)
            const title = resumeDisplayTitle(item)
            const showSubtitleName = Boolean(item.name?.trim() && item.name.trim() !== title)

            return (
              <li key={item.id} className="group/ver relative">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(item.id)
                    if (compareMode) setCompareMode(false)
                  }}
                  className={cn(
                    'flex w-full cursor-pointer flex-col gap-1.5 rounded-xl px-2.5 py-2.5 text-left transition-all duration-150',
                    selected && 'bg-accent-soft/85',
                    !selected && inCompare && 'bg-surface',
                    !selected && !inCompare && 'hover:bg-chrome-subtle',
                  )}
                >
                  <span className="flex items-center gap-1.5 pr-6">
                    <span
                      className={cn(
                        'shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight',
                        badge.className,
                      )}
                    >
                      {badge.tag}
                    </span>
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-[13px]',
                        selected ? 'font-semibold text-body' : 'font-medium text-body',
                      )}
                      title={title}
                    >
                      {title}
                    </span>
                  </span>

                  <span className="flex items-center justify-between gap-2 text-[11.5px] text-muted">
                    <span className="truncate tabular-nums">
                      {showSubtitleName ? `${item.name} · ` : ''}
                      {formatRelative(item.syncedAt)}
                    </span>
                    {active && (
                      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-success">
                        <span className="h-1.5 w-1.5 rounded-full bg-success" />
                        当前使用
                      </span>
                    )}
                    {!active && compareMode && item.id === baseId && (
                      <span className="shrink-0 rounded bg-surface2 px-1 py-0.5 font-mono text-[10px] font-semibold text-body2">
                        基准 A
                      </span>
                    )}
                    {!active && compareMode && item.id === targetId && (
                      <span className="shrink-0 rounded bg-accent-soft px-1 py-0.5 font-mono text-[10px] font-semibold text-accent">
                        目标 B
                      </span>
                    )}
                  </span>
                </button>

                {/* 二次确认删除按钮 */}
                <div className="absolute right-2 top-2 opacity-0 transition-opacity group-hover/ver:opacity-100 group-focus-within/ver:opacity-100">
                  <ConfirmButton
                    title="删除此简历版本"
                    ariaLabel={`删除 ${title}`}
                    confirmLabel="确认"
                    onConfirm={() => void handleDelete(item)}
                    className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                  >
                    <IconTrash size={13} />
                  </ConfirmButton>
                </div>
              </li>
            )
          })}
        </ul>
        )}

        {/* 我的模板（内置模板在右侧画廊） */}
        {mode === 'templates' && (
          <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
            <li className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted">
              我的模板
            </li>
            {!templatesLoading && templates.length === 0 && (
              <li className="px-3 py-4 text-[12.5px] leading-relaxed text-muted">
                在右侧选一套内置模板，调好参数后可以「存为我的模板」。
              </li>
            )}
            {templates.map((tpl) => {
              const id = String(tpl.id)
              const selected = effectiveTemplateId === id
              return (
                <li key={tpl.id} className="group/tpl relative">
                  <button
                    type="button"
                    onClick={() => requestApplyTemplate({ id, title: tpl.title, style: resolveStyle(tpl.style), builtin: false })}
                    className={cn(
                      'flex w-full flex-col gap-1 rounded-xl px-2.5 py-2.5 text-left transition-all duration-150',
                      selected ? 'bg-accent-soft/85' : 'hover:bg-chrome-subtle',
                    )}
                  >
                    <div className="flex items-center gap-1.5 pr-6">
                      <span
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 rounded-full ring-1 ring-line"
                        style={{ backgroundColor: resolveStyle(tpl.style).accentColor }}
                      />
                      <span
                        className={cn(
                          'min-w-0 flex-1 truncate text-[13px]',
                          selected ? 'font-semibold text-body' : 'font-medium text-body',
                        )}
                        title={tpl.title}
                      >
                        {tpl.title}
                      </span>
                    </div>
                    <span className="truncate text-[11.5px] tabular-nums text-muted">
                      {formatRelative(tpl.updatedAt)}
                    </span>
                  </button>
                  <div className="absolute right-2 top-2 opacity-0 transition-opacity group-hover/tpl:opacity-100 group-focus-within/tpl:opacity-100">
                    <ConfirmButton
                      title="删除此模板"
                      ariaLabel={`删除模板 ${tpl.title}`}
                      confirmLabel="确认"
                      onConfirm={() => void handleDeleteTemplate(tpl)}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                    >
                      <IconTrash size={13} />
                    </ConfirmButton>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </SidebarFrame>

      {/* 右侧圆角悬浮工作区 */}
      <section className="ui-pane my-1.5 mr-1.5 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[10px]">
        <header className="flex h-[44px] shrink-0 items-center justify-between gap-3 px-4 [--wails-draggable:drag]">
          {editor ? (
            <>
              <div className="flex min-w-0 items-center gap-1 [--wails-draggable:no-drag]">
                <button
                  type="button"
                  onClick={closeEditor}
                  aria-label="关闭编辑器"
                  title="关闭编辑器"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface2/80 hover:text-body"
                >
                  <IconX size={14} />
                </button>
                <span className="truncate px-1 text-[12.5px] text-muted">
                  编辑简历 · 保存后生成新的版本，原版本保留可对比
                </span>
                <SelectMenu
                  value={editor.templateId}
                  options={cardTemplates.map((tpl) => ({
                    value: tpl.id,
                    label: tpl.title,
                    description: tpl.builtin ? '内置模板' : '我的模板',
                  }))}
                  onChange={updateEditorTemplate}
                  title="简历模板"
                  variant="ghost"
                  className="ml-1 max-w-[160px] border border-line/70 bg-canvas"
                  minMenuWidth={190}
                />
              </div>

              <div className="flex shrink-0 items-center gap-1.5 [--wails-draggable:no-drag]">
                {exportedPath && (
                  <Button size="sm" variant="subtle" onClick={() => void OpenPath(exportedPath)}>
                    <IconFolderOpen size={13} />
                    打开文件
                  </Button>
                )}
                <Button size="sm" variant="subtle" disabled={exporting} onClick={() => void exportEditorPDF()}>
                  <IconDownload size={13} />
                  {exporting ? '导出中…' : '导出 PDF'}
                </Button>
                <Button size="sm" variant="primary" disabled={saving} onClick={() => void saveEditor()}>
                  <IconCheck size={13} />
                  {saving ? '保存中…' : '保存为新版本'}
                </Button>
              </div>
            </>
          ) : (
            <>
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-muted tabular-nums">
            {(() => {
              if (compareMode) {
                return (
                  <span className="truncate">
                    版本对比
                    {baseResume && targetResume && (
                      <>
                        {' · '}
                        {diffSummary.added === 0 && diffSummary.removed === 0 && metaChanges.length === 0
                          ? '两个版本无差异'
                          : `${diffSummary.changedSections} 个分区有变动（+${diffSummary.added} / -${diffSummary.removed} 行）`}
                      </>
                    )}
                  </span>
                )
              }
              if (mode === 'versions' && current) {
                return (
                  <span className="truncate">
                    {isItemActive(current) ? '当前使用简历' : '历史版本预览'} · 更新于 {formatTime(current.syncedAt)}
                  </span>
                )
              }
              return <span>{mode === 'templates' ? '简历模板' : '简历工作区'}</span>
            })()}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 [--wails-draggable:no-drag]">
            {mode === 'versions' && (
              <>
            {resumes.length >= 2 && (
              <Button
                size="sm"
                variant={compareMode ? 'primary' : 'subtle'}
                onClick={toggleCompareMode}
              >
                <IconCompare size={13} />
                {compareMode ? '退出对比' : '版本对比'}
              </Button>
            )}

            {!compareMode && current && (
              <>
                {!isItemActive(current) && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={switchingId === current.id}
                    onClick={() => void handleSetActive(current)}
                  >
                    <IconCheck size={13} />
                    {switchingId === current.id ? '切换中…' : '设为当前使用'}
                  </Button>
                )}

                <Button
                  size="sm"
                  variant="subtle"
                  onClick={() => setDetailView(detailView === 'paper' ? 'outline' : 'paper')}
                >
                  {detailView === 'paper' ? <IconResume size={13} /> : <IconEye size={13} />}
                  {detailView === 'paper' ? '结构视图' : '纸面预览'}
                </Button>

                <Button size="sm" variant="subtle" onClick={openResumeEditor}>
                  <IconEdit size={13} />
                  编辑简历
                </Button>

                <Button size="sm" variant="subtle" onClick={() => void copyResume(current)}>
                  {copiedId === `resume:${current.id}` ? (
                    <IconCheck size={13} className="text-success" />
                  ) : (
                    <IconCopy size={13} />
                  )}
                  {copiedId === `resume:${current.id}` ? '已复制' : '复制全文'}
                </Button>

                <ConfirmButton
                  title="删除当前预览版本"
                  ariaLabel="删除简历版本"
                  confirmLabel="确认删除"
                  onConfirm={() => void handleDelete(current)}
                  className="inline-flex h-7 items-center justify-center gap-1 rounded-lg px-2 text-[13px] text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                >
                  <IconTrash size={13} />
                </ConfirmButton>
              </>
            )}
              </>
            )}
          </div>
            </>
          )}
        </header>

        {/* 操作提示条 */}
        {notice && (
          <div className="shrink-0 px-6 pb-2">
            <Notice kind={notice.kind} className="flex items-center justify-between gap-3">
              <span>{notice.text}</span>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => setNotice(null)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md opacity-70 hover:opacity-100"
              >
                <IconX size={13} />
              </button>
            </Notice>
          </div>
        )}

        {/* 版本对比控制栏 */}
        {compareMode && resumes.length >= 2 && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-y border-line/70 bg-surface/55 px-6 py-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="shrink-0 text-[12px] font-medium text-muted">基准 A</span>
                <SelectMenu
                  value={baseId ? String(baseId) : ''}
                  options={versionMenuOptions}
                  onChange={(val) => setBaseId(Number(val))}
                  variant="ghost"
                  className="max-w-[210px] border border-line/80 bg-canvas"
                  minMenuWidth={230}
                />
              </div>

              <button
                type="button"
                title="互换基准版本与目标版本"
                aria-label="互换基准版本与目标版本"
                onClick={swapCompareVersions}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface2 hover:text-body"
              >
                <IconSwap size={14} />
              </button>

              <div className="flex items-center gap-1.5">
                <span className="shrink-0 text-[12px] font-medium text-muted">目标 B</span>
                <SelectMenu
                  value={targetId ? String(targetId) : ''}
                  options={versionMenuOptions}
                  onChange={(val) => setTargetId(Number(val))}
                  variant="ghost"
                  className="max-w-[210px] border border-line/80 bg-canvas"
                  minMenuWidth={230}
                />
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-surface2/80 px-2.5 py-1 font-mono text-[12px] tabular-nums">
                <span className="font-semibold text-success">+{diffSummary.added}</span>
                <span className="text-muted">/</span>
                <span className="font-semibold text-danger">-{diffSummary.removed}</span>
              </span>

              <button
                type="button"
                onClick={() => setOnlyChanges((v) => !v)}
                className={cn(
                  'inline-flex h-7 items-center rounded-lg px-2.5 text-[12.5px] font-medium transition-colors',
                  onlyChanges
                    ? 'bg-accent-soft text-accent'
                    : 'bg-surface2/70 text-muted hover:text-body',
                )}
              >
                仅看变更
              </button>
            </div>
          </div>
        )}

        {/* 主体区域：编辑器 / 模板引导 / 空态 / 版本对比 / 单版本详情 */}
        {editor ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ResumeEditor doc={editor.doc} style={editor.style} onChange={updateEditorDoc} />
          </div>
        ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {mode === 'templates' ? (
            templatesView === 'design' ? (
              <div
                className={cn(
                  'grid min-h-0 gap-5 px-5 py-4 min-[1180px]:grid-cols-[minmax(340px,380px)_minmax(0,1fr)]',
                  // 宽窗口把聊天面板作为第三列常驻；窄窗口放到预览下方（占满整行、固定高度）
                  designChatOpen &&
                    'min-[1360px]:grid-cols-[minmax(320px,360px)_minmax(0,1fr)_minmax(320px,360px)]',
                )}
              >
                {/* 参数面板固定宽度、自己滚动；预览占满剩余宽度 */}
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
                  <DesignPanel
                    style={designStyle}
                    templateTitle={currentTemplateTitle}
                    dirty={designDraft !== null}
                    saving={savingDesign}
                    onChange={(next) => setDesignDraft(next)}
                    onSave={current ? () => void saveDesign() : () => showNotice('error', '先在左侧选一份简历，再保存设计')}
                    onReset={resetDesign}
                  />
                  <Button size="sm" variant="subtle" onClick={() => setNamingTemplate(`${currentTemplateTitle} 我的`)}>
                    <IconPlus size={13} />
                    存为我的模板
                  </Button>
                </div>
                <aside aria-label="设计预览" className="flex min-h-0 flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
                    <span className="truncate">
                      实时预览 · {currentTemplateTitle}
                      {current ? '' : ' · 示例内容'}
                      {designDraft !== null ? ' · 未保存' : ''}
                    </span>
                    <Button
                      size="sm"
                      variant={designChatOpen ? 'primary' : 'subtle'}
                      onClick={toggleDesignChat}
                      aria-pressed={designChatOpen}
                      title="让助手在聊天里直接调整模板样式"
                    >
                      <IconSparkles size={13} />
                      {designChatOpen ? '收起 AI 助手' : 'AI 助手'}
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto rounded-[10px] bg-surface2/40 p-2">
                    <PaperPreview doc={current ? docFromResume(current) : SAMPLE_DOC} style={designStyle} zoom="fit" />
                  </div>
                </aside>

                {designChatOpen && (
                  <div className="col-span-full h-[min(56vh,520px)] min-h-[360px] min-[1360px]:col-span-1 min-[1360px]:h-auto min-[1360px]:min-h-0">
                    <ChatPanel
                      variant="panel"
                      scopeKey="design"
                      designContext={designContext}
                      onDesignStyle={applyAgentStyle}
                      onDesignSaved={handleAgentSaved}
                      onDesignTemplates={handleAgentTemplates}
                      onClose={toggleDesignChat}
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-3 px-6 py-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <h2 className="text-[15px] font-semibold text-body">选一套模板，内容不变只换外观</h2>
                    <p className="text-[12.5px] text-muted">
                      {current
                        ? `当前简历：${resumeDisplayTitle(current)} · ${currentTemplateTitle}`
                        : '还没有简历：先在「版本」里新建或导入一份，模板会套用到那份简历上'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {!current && (
                      <Button size="sm" variant="primary" onClick={startBlankResume}>
                        <IconPlus size={13} />
                        新建空白简历
                      </Button>
                    )}
                    <Button size="sm" variant="subtle" onClick={() => goTemplates('design')}>
                      <IconEdit size={13} />
                      调设计参数
                    </Button>
                  </div>
                </div>
                {cardTemplates.length === 0 ? (
                  <EmptyState icon={<IconResume size={20} />} title="模板加载中…" className="py-16">
                    正在读取内置模板。
                  </EmptyState>
                ) : (
                  <TemplateGallery
                    templates={cardTemplates}
                    activeId={effectiveTemplateId}
                    sample={current ? docFromResume(current) : SAMPLE_DOC}
                    onApply={requestApplyTemplate}
                    onDelete={(tpl) => {
                      const matched = templates.find((item) => String(item.id) === tpl.id)
                      if (matched) void handleDeleteTemplate(matched)
                    }}
                    onSaveCurrent={() => setNamingTemplate(`${currentTemplateTitle} 我的`)}
                    saving={savingDesign}
                  />
                )}
              </div>
            )
          ) : resumes.length === 0 && !loading ? (
            <EmptyState
              icon={<IconResume size={20} />}
              title="还没有简历"
              className="h-full"
              action={
                <div className="flex flex-col items-center gap-2">
                  <Button variant="primary" disabled={importing} onClick={openFilePicker}>
                    <IconUpload size={14} />
                    {importing ? '正在解析导入…' : '导入本地简历'}
                  </Button>
                  <span className="text-[12px] text-muted">支持拖拽 PDF、Markdown 或文本文件（最大 10MB）</span>
                </div>
              }
            >
              支持直接导入本地 PDF / Markdown 附件简历，或在浏览器打开 BOSS 直聘「在线简历」页点击扩展「同步简历」，用于生成打招呼语和 AI 对话。
            </EmptyState>
          ) : compareMode && baseResume && targetResume ? (
            <div className="flex w-full flex-col gap-5 px-8 pb-14 pt-5">
              {/* 基本信息差异 */}
              {metaChanges.length > 0 && (
                <section className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[13px] font-semibold text-body2">基本信息变更</h3>
                    <Badge tone="accent">{metaChanges.length} 项</Badge>
                  </div>
                  <div className="divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface">
                    {metaChanges.map((item) => (
                      <div key={item.label} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[13.5px]">
                        <span className="w-12 shrink-0 text-[12.5px] font-medium text-muted">{item.label}</span>
                        <span className="rounded-md bg-danger-soft px-2 py-0.5 text-danger line-through">
                          {item.before}
                        </span>
                        <span className="text-muted">→</span>
                        <span className="rounded-md bg-success-soft px-2 py-0.5 font-medium text-success">
                          {item.after}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* 分区逐项行级 diff */}
              {baseResume.id === targetResume.id ? (
                <div className="rounded-2xl bg-surface px-6 py-10 text-center text-[13.5px] text-muted">
                  基准版本与目标版本相同，请在上方选择两个不同的版本进行对比。
                </div>
              ) : visibleDiffs.length === 0 ? (
                <div className="rounded-2xl bg-surface px-6 py-10 text-center text-[13.5px] text-muted">
                  {metaChanges.length === 0 ? '两个版本的分区内容完全一致，没有文本差异。' : '各分区正文没有变化。'}
                </div>
              ) : (
                visibleDiffs.map((sec) => {
                  const displayLines = onlyChanges
                    ? sec.lines.filter((l) => l.kind !== 'equal')
                    : sec.lines

                  return (
                    <section key={sec.id} className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-[13px] font-semibold text-body2">{sec.label}</h3>
                        <div className="flex items-center gap-1.5">
                          {sec.status === 'added' && <Badge tone="success">新增分区</Badge>}
                          {sec.status === 'removed' && <Badge tone="danger">已删分区</Badge>}
                          {sec.status === 'unchanged' && <Badge tone="neutral">无变化</Badge>}
                          {sec.status === 'changed' && (
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-surface2 px-2 py-0.5 font-mono text-[11.5px] tabular-nums">
                              {sec.addedCount > 0 && <span className="text-success">+{sec.addedCount}</span>}
                              {sec.removedCount > 0 && <span className="text-danger">-{sec.removedCount}</span>}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="overflow-hidden rounded-2xl bg-surface font-sans text-[13.5px] leading-[1.7]">
                        {displayLines.map((line, lineIdx) => (
                          <div
                            key={`${sec.id}-${lineIdx}`}
                            className={cn(
                              'flex gap-2.5 px-4 py-1',
                              line.kind === 'add' && 'bg-success-soft/80 text-body',
                              line.kind === 'remove' && 'bg-danger-soft/80 text-danger',
                              line.kind === 'equal' && 'text-body2',
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                'w-3.5 shrink-0 select-none text-center font-mono text-[12px] font-semibold',
                                line.kind === 'add' && 'text-success',
                                line.kind === 'remove' && 'text-danger',
                                line.kind === 'equal' && 'text-muted/45',
                              )}
                            >
                              {diffSign(line.kind)}
                            </span>
                            <span
                              className={cn(
                                'min-w-0 flex-1 whitespace-pre-wrap break-words',
                                line.kind === 'remove' && 'line-through decoration-danger/70',
                                line.kind === 'add' && 'text-body',
                              )}
                            >
                              {line.text || '\u00A0'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )
                })
              )}
            </div>
          ) : current && detailView === 'paper' ? (
            <div className="flex w-full flex-col gap-4 px-6 pb-10 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[18px] font-semibold leading-snug tracking-[-0.02em] text-body">
                  {current.name || resumeDisplayTitle(current)}
                </h2>
                <Badge tone="neutral">{currentTemplateTitle}</Badge>
                {isItemActive(current) ? <Badge tone="success">当前使用</Badge> : <Badge tone="neutral">历史快照</Badge>}
                <span className="text-[12.5px] text-muted">与导出的 PDF 同一套版式</span>
              </div>
              <PaperPreview doc={docFromResume(current)} style={currentStyle} zoom="fit" />
            </div>
          ) : current ? (
            <div className="flex w-full flex-col gap-6 px-9 pb-14 pt-4">
              <header className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[21px] font-semibold leading-snug tracking-[-0.02em] text-body">
                    {current.name || resumeDisplayTitle(current)}
                  </h2>
                  <span
                    className={cn(
                      'rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold',
                      sourceMeta(current.source).className,
                    )}
                  >
                    {sourceMeta(current.source).tag}
                  </span>
                  {isItemActive(current) ? (
                    <Badge tone="success">当前使用</Badge>
                  ) : (
                    <Badge tone="neutral">历史快照</Badge>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] text-muted">
                  {current.label && current.label !== current.name && <span>{current.label}</span>}
                  {(current.phone || current.email) && (
                    <span>{[current.phone, current.email].filter(Boolean).join(' · ')}</span>
                  )}
                  {!current.phone && !current.email && !current.label && <span>本地简历快照</span>}
                </div>

                {/* 章节快速跳转 */}
                {viewSections.length > 1 && (
                  <nav aria-label="简历目录" className="mt-1 flex flex-wrap gap-1.5">
                    {viewSections.map((sec) => {
                      const isCurSec = activeSectionKey === sec.key
                      return (
                        <button
                          key={sec.key}
                          type="button"
                          onClick={() => jumpToSection(sec.key)}
                          className={cn(
                            'rounded-lg px-2.5 py-1 text-[12px] transition-colors',
                            isCurSec
                              ? 'bg-accent-soft font-medium text-accent'
                              : 'bg-surface2/75 text-body2 hover:bg-surface-hover',
                          )}
                        >
                          {sec.label}
                        </button>
                      )
                    })}
                  </nav>
                )}
              </header>

              {viewSections.length > 0 ? (
                <div className="flex flex-col gap-5">
                  {viewSections.map((section) => (
                    <section
                      key={section.key}
                      id={`resume-section-${section.key}`}
                      className="flex scroll-mt-5 flex-col gap-2"
                    >
                      <h3 className="text-[13px] font-semibold text-body2">{section.label}</h3>
                      <div className="rounded-2xl bg-surface px-5 py-4">
                        <SectionBody section={section} />
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <pre className="whitespace-pre-wrap break-words rounded-2xl bg-surface p-5 font-sans text-[14px] leading-[1.75] text-body">
                  {current.text}
                </pre>
              )}
            </div>
          ) : null}
        </div>
        )}
      </section>

      {pendingApply !== null && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/25 p-6"
          role="dialog"
          aria-modal="true"
          aria-label="套用模板"
        >
          <div className="ui-popover w-full max-w-[400px] rounded-2xl p-4">
            <h3 className="text-[14px] font-semibold text-body">还有未保存的设计改动</h3>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              套用「{pendingApply.title}」会丢弃当前调好但未保存的参数。
            </p>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button variant="subtle" onClick={() => setPendingApply(null)}>
                取消
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  const target = pendingApply
                  setPendingApply(null)
                  void saveDesign().then((savedOk) => {
                    // 保存失败时中止套用：applyTemplate 成功会清空草稿，失败的保存不该被连带丢弃
                    if (savedOk && target) void applyTemplate(target)
                  })
                }}
              >
                先保存设计再套用
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const target = pendingApply
                  setPendingApply(null)
                  setDesignDraft(null)
                  if (target) void applyTemplate(target)
                }}
              >
                丢弃并套用
              </Button>
            </div>
          </div>
        </div>
      )}

      {confirmDiscardEditor && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/25 p-6"
          role="dialog"
          aria-modal="true"
          aria-label="放弃未保存的修改"
        >
          <div className="ui-popover w-full max-w-[380px] rounded-2xl p-4">
            <h3 className="text-[14px] font-semibold text-body">放弃未保存的修改？</h3>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              当前编辑还没有保存。放弃后本次改动无法恢复；也可以先保存再关闭。
            </p>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button variant="subtle" onClick={() => setConfirmDiscardEditor(false)}>
                继续编辑
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setConfirmDiscardEditor(false)
                  setEditor(null)
                  setEditorDirty(false)
                  setExportedPath('')
                }}
              >
                放弃修改并关闭
              </Button>
            </div>
          </div>
        </div>
      )}

      {namingTemplate !== null && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/25 p-6"
          role="dialog"
          aria-modal="true"
          aria-label="保存为我的模板"
        >
          <form
            className="ui-popover w-full max-w-[380px] rounded-2xl p-4"
            onSubmit={(event) => {
              event.preventDefault()
              void saveAsTemplate(namingTemplate)
            }}
          >
            <h3 className="text-[14px] font-semibold text-body">保存为我的模板</h3>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              只保存外观参数，不包含简历内容；之后可以套用到任意一份简历。
            </p>
            <input
              autoFocus
              value={namingTemplate}
              onChange={(event) => setNamingTemplate(event.target.value)}
              placeholder="模板名称"
              aria-label="模板名称"
              className="ui-field-input mt-3 w-full"
            />
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="subtle" disabled={savingTemplate} onClick={() => setNamingTemplate(null)}>
                取消
              </Button>
              <Button type="submit" variant="primary" disabled={savingTemplate}>
                {savingTemplate ? '保存中…' : '保存'}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
