/** 简历工作区：支持本地 PDF / Markdown / TXT 导入、历史版本切换与分区行级版本对比。 */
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
import SelectMenu, { type MenuOption } from './ui/SelectMenu'
import ResumeEditor from './resume/ResumeEditor'
import SectionBody from './resume/SectionBody'
import {
  SECTION_PRESETS,
  docFromBinding,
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
  IconFolderOpen,
  IconPlus,
  IconResume,
  IconSwap,
  IconTrash,
  IconUpload,
  IconX,
} from './ui/icons'

const MAX_IMPORT_BYTES = 10 * 1024 * 1024 // 10MB
const ACCEPT_EXTS = ['.pdf', '.md', '.markdown', '.txt']

interface ResumePageProps {
  /** 外部（如后台定时轮询同步）感知到的最新生效简历，用于触发版本列表同步刷新 */
  activeResume: ResumeModel | null
  /** 导入、切换或删除简历后同步通知 App.tsx 更新当前生效简历 */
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

/**
 * 轻量纯 TS 行级 LCS Diff：
 * 先裁剪相同前后缀缩小规模，常规简历毫秒级完成；超大文本自动降级避免卡顿。
 */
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

  // 矩阵过大时做安全降级，防止极端超大文本阻塞渲染
  if (m * n > 250_000) {
    return [
      ...head,
      ...midA.map((text) => ({ kind: 'remove' as const, text })),
      ...midB.map((text) => ({ kind: 'add' as const, text })),
      ...tail,
    ]
  }

  // LCS 动态规划表（扁平 Uint32Array，低内存占用）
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

  // 先按目标版本 B 的顺序对齐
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

  // 再补上基准版本 A 中独有（被删掉）的分区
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

type EditorState =
  | { target: 'template'; id: number | null; title: string; createdAt: number; doc: ResumeDoc }
  | { target: 'resume'; resumeId: number; doc: ResumeDoc }

export default function ResumePage({ activeResume, onActiveChange }: ResumePageProps) {
  const [resumes, setResumes] = useState<ResumeModel[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [activeSectionKey, setActiveSectionKey] = useState('')
  const [importing, setImporting] = useState(false)
  const [switchingId, setSwitchingId] = useState<number | null>(null)
  const [copiedId, setCopiedId] = useState('')
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)

  // 简历 / 模板双模式：同一个窗口左侧切列表，右侧切内容
  const [mode, setMode] = useState<'versions' | 'templates'>('versions')
  const [templates, setTemplates] = useState<ResumeTemplate[]>([])
  const [templatesLoading, setTemplatesLoading] = useState(true)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [editorDirty, setEditorDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportedPath, setExportedPath] = useState('')

  // 版本对比模式状态
  const [compareMode, setCompareMode] = useState(false)
  const [baseId, setBaseId] = useState<number | null>(null)
  const [targetId, setTargetId] = useState<number | null>(null)
  const [onlyChanges, setOnlyChanges] = useState(false)

  // 拖拽上传状态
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
      const list = (await ResumeTemplates()) ?? []
      setTemplates(list)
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

  // 当扩展在后台同步了新的 BOSS 简历（activeResume 变化）时自动刷新列表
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

  // 优先用版本自带的结构化内容渲染（手动编辑 / 模板生成的版本），否则按文本特征切分
  const viewSections = useMemo<DocSection[]>(() => {
    if (!current) return []
    const docSections = current.doc?.sections ?? []
    if (docSections.length > 0) return docSections.map(sectionFromBinding)
    return (current.sections ?? []).map((section) => sectionFromRaw(section.key, section.label, section.text))
  }, [current])

  const startBlankTemplate = () => {
    if (editorDirty) {
      showNotice('error', '当前编辑还未保存，请先保存或关闭编辑器')
      return
    }
    const doc = emptyDoc()
    doc.sections = SECTION_PRESETS.map((preset) => emptySection(preset))
    setMode('templates')
    setEditor({ target: 'template', id: null, title: '', createdAt: 0, doc })
    setEditorDirty(false)
    setExportedPath('')
  }

  const openTemplate = (tpl: ResumeTemplate) => {
    if (editorDirty) {
      showNotice('error', '当前编辑还未保存，请先保存或关闭编辑器')
      return
    }
    setMode('templates')
    setEditor({
      target: 'template',
      id: tpl.id,
      title: tpl.title,
      createdAt: tpl.createdAt,
      doc: docFromBinding(tpl.doc),
    })
    setEditorDirty(false)
    setExportedPath('')
  }

  const openResumeEditor = () => {
    if (!current) return
    if (editorDirty) {
      showNotice('error', '当前编辑还未保存，请先保存或关闭编辑器')
      return
    }
    setEditor({ target: 'resume', resumeId: current.id, doc: docFromResume(current) })
    setEditorDirty(false)
    setExportedPath('')
  }

  const updateEditorDoc = (doc: ResumeDoc) => {
    setEditor((prev) => (prev ? { ...prev, doc } : prev))
    setEditorDirty(true)
  }

  const updateEditorTitle = (title: string) => {
    setEditor((prev) => (prev && prev.target === 'template' ? { ...prev, title } : prev))
    setEditorDirty(true)
  }

  const closeEditor = () => {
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
    setSaving(true)
    try {
      if (editor.target === 'template') {
        const saved = await SaveResumeTemplate({
          id: editor.id ?? 0,
          title: editor.title,
          doc: docToBinding(editor.doc),
          createdAt: editor.createdAt,
          updatedAt: 0,
        })
        if (!saved) throw new Error('后端未返回保存结果')
        setEditor({
          target: 'template',
          id: saved.id,
          title: saved.title,
          createdAt: saved.createdAt,
          doc: docFromBinding(saved.doc),
        })
        setEditorDirty(false)
        await refreshTemplates()
        showNotice('ok', `已保存模板「${saved.title}」`)
      } else {
        const saved = await SaveResumeVersion(docToBinding(editor.doc))
        await refreshList(saved?.id ?? null)
        setEditor(null)
        setEditorDirty(false)
        setExportedPath('')
        showNotice('ok', '已保存为新的简历版本，并设为当前使用')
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
      const path = await ExportResumePDF(docToBinding(editor.doc))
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
      if (editor?.target === 'template' && editor.id === tpl.id) {
        setEditor(null)
        setEditorDirty(false)
      }
      await refreshTemplates()
      showNotice('ok', `已删除模板「${tpl.title}」`)
    } catch (err) {
      showNotice('error', `删除模板失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 进入或维持版本对比模式时，保证基准 A / 目标 B 合法有效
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
    if (!compareMode) {
      const tId = current?.id ?? resumes[0].id
      const bId = resumes.find((r) => r.id !== tId)?.id ?? resumes[1].id
      setTargetId(tId)
      setBaseId(bId)
      setCompareMode(true)
    } else {
      setCompareMode(false)
    }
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
          <p className="text-[12.5px] text-muted">支持 PDF / Markdown (.md) / 纯文本 (.txt)，最大 10MB</p>
        </div>
      )}

      {/* 左侧历史版本栏（252px，与其他视图保持完全一致的 macOS 无边框侧栏几何） */}
      <aside className="flex w-[252px] shrink-0 flex-col pr-2">
        <div className="h-[52px] shrink-0 [-webkit-app-region:drag]" />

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

        {/* 本地导入 / 新建模板入口 */}
        <div className="px-2 pb-2">
          {mode === 'versions' ? (
            <button
              type="button"
              disabled={importing}
              onClick={openFilePicker}
              className="flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-chrome-subtle px-3 text-[13px] font-medium text-body transition-all hover:bg-chrome-hover active:scale-[0.99] disabled:opacity-50"
            >
              <IconUpload size={14} className="text-accent" />
              <span>{importing ? '正在解析导入…' : '导入本地简历'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={startBlankTemplate}
              className="flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-chrome-subtle px-3 text-[13px] font-medium text-body transition-all hover:bg-chrome-hover active:scale-[0.99]"
            >
              <IconPlus size={14} className="text-accent" />
              <span>新建模板</span>
            </button>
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
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSelectedId(item.id)
                    if (compareMode) setCompareMode(false)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelectedId(item.id)
                      if (compareMode) setCompareMode(false)
                    }
                  }}
                  className={cn(
                    'flex w-full cursor-pointer flex-col gap-1.5 rounded-xl px-2.5 py-2.5 text-left transition-all duration-150',
                    selected
                      ? 'bg-canvas shadow-[var(--shadow-xs)]'
                      : inCompare
                        ? 'bg-accent-soft/60'
                        : 'hover:bg-chrome-subtle',
                  )}
                >
                  <div className="flex items-center gap-1.5 pr-6">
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
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-muted">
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
                  </div>
                </div>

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

        {/* 模板列表 */}
        {mode === 'templates' && (
          <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
            {!templatesLoading && templates.length === 0 && (
              <li className="px-3 py-6 text-center text-[12.5px] leading-relaxed text-muted">
                暂无模板。新建模板并填好信息后，可一键导出 A4 PDF 简历。
              </li>
            )}
            {templates.map((tpl) => {
              const selected = editor?.target === 'template' && editor.id === tpl.id
              const sectionCount = (tpl.doc?.sections ?? []).length
              return (
                <li key={tpl.id} className="group/tpl relative">
                  <button
                    type="button"
                    onClick={() => openTemplate(tpl)}
                    className={cn(
                      'flex w-full flex-col gap-1.5 rounded-xl px-2.5 py-2.5 text-left transition-all duration-150',
                      selected ? 'bg-canvas shadow-[var(--shadow-xs)]' : 'hover:bg-chrome-subtle',
                    )}
                  >
                    <div className="flex items-center gap-1.5 pr-6">
                      <span className="shrink-0 rounded-md bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight text-accent">
                        TPL
                      </span>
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
                      {sectionCount} 个分区 · {formatRelative(tpl.updatedAt)}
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
      </aside>

      {/* 右侧圆角悬浮工作区 */}
      <section className="ui-sheet my-2 mr-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[14px]">
        <header className="flex h-[44px] shrink-0 items-center justify-between gap-3 px-4 [-webkit-app-region:drag]">
          {editor ? (
            <>
              <div className="flex min-w-0 items-center gap-1 [-webkit-app-region:no-drag]">
                <button
                  type="button"
                  onClick={closeEditor}
                  aria-label="关闭编辑器"
                  title="关闭编辑器"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface2/80 hover:text-body"
                >
                  <IconX size={14} />
                </button>
                {editor.target === 'template' ? (
                  <input
                    value={editor.title}
                    onChange={(event) => updateEditorTitle(event.target.value)}
                    placeholder="模板名称"
                    aria-label="模板名称"
                    className="min-w-0 flex-1 border-0 bg-transparent px-1 text-[13.5px] font-medium text-body placeholder:text-muted/70 focus:outline-none"
                  />
                ) : (
                  <span className="truncate px-1 text-[12.5px] text-muted">
                    编辑简历 · 保存后生成新的版本，原版本保留可对比
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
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
                  {saving ? '保存中…' : editor.target === 'template' ? '保存模板' : '保存为新版本'}
                </Button>
              </div>
            </>
          ) : (
            <>
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-muted tabular-nums">
            {compareMode ? (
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
            ) : mode === 'versions' && current ? (
              <>
                <span className="truncate">
                  {isItemActive(current) ? '当前使用简历' : '历史版本预览'} · 更新于 {formatTime(current.syncedAt)}
                </span>
              </>
            ) : (
              <span>{mode === 'templates' ? '简历模板' : '简历工作区'}</span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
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
            <ResumeEditor doc={editor.doc} onChange={updateEditorDoc} />
          </div>
        ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {mode === 'templates' ? (
            <EmptyState
              icon={<IconResume size={20} />}
              title={templates.length > 0 ? '选择一个模板继续编辑' : '还没有简历模板'}
              className="h-full"
              action={
                <Button variant="primary" onClick={startBlankTemplate}>
                  <IconPlus size={14} />
                  新建模板
                </Button>
              }
            >
              模板是结构化、可复用的简历内容：填好基本信息、工作与项目经历后，可一键导出 A4 PDF，也能作为新版本用于打招呼语与 AI 对话。
            </EmptyState>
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
                  <span className="text-[12px] text-muted">支持拖拽 .pdf / .md / .txt 文件到此处（最大 10MB）</span>
                </div>
              }
            >
              支持直接导入本地 PDF / Markdown 附件简历，或在浏览器打开 BOSS 直聘「在线简历」页点击扩展「同步简历」，用于生成打招呼语和 AI 对话。
            </EmptyState>
          ) : compareMode && baseResume && targetResume ? (
            <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-8 pb-14 pt-5">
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
                              {line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}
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
          ) : current ? (
            <div className="mx-auto flex w-full max-w-[740px] flex-col gap-6 px-9 pb-14 pt-4">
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
    </div>
  )
}
