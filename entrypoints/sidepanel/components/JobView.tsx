import { useEffect, useRef, useState } from 'react'

import type { Assessment, GreetingResult } from '@/lib/api.ts'
import type { JobInfo } from '@/lib/boss/messages.ts'
import { Badge, Button, Description, Hint, Notice, SectionTitle, cn } from '../ui'
import { IconAlert, IconCheck, IconCopy, IconRefresh, IconSend, IconSparkles } from '../ui/icons.tsx'

interface Props {
  job: JobInfo
  onRefresh: () => void
  /** app 里是否已有可用的模型（没有就禁用生成） */
  modelReady: boolean
}

export function JobView({ job, onRefresh, modelReady }: Props) {
  const [copiedAll, setCopiedAll] = useState(false)
  const [copiedGreeting, setCopiedGreeting] = useState(false)
  const [greeting, setGreeting] = useState('')
  const [assessment, setAssessment] = useState<Assessment | null>(null)
  const [violations, setViolations] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [filled, setFilled] = useState(false)
  const mountedRef = useRef(true)
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      for (const id of timersRef.current) clearTimeout(id)
      timersRef.current = []
    }
  }, [])

  const schedule = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current = timersRef.current.filter((item) => item !== id)
      if (mountedRef.current) fn()
    }, ms)
    timersRef.current.push(id)
  }

  const copyAll = async () => {
    const text = [job.title, job.salary, job.company, job.meta.join(' · '), '', job.description].filter(Boolean).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopiedAll(true)
      schedule(() => setCopiedAll(false), 1500)
    } catch {
      setError('复制失败，请检查浏览器剪贴板权限')
    }
  }

  const copyGreeting = async () => {
    if (!greeting) return
    try {
      await navigator.clipboard.writeText(greeting)
      setCopiedGreeting(true)
      schedule(() => setCopiedGreeting(false), 1500)
    } catch {
      setError('复制失败，请检查浏览器剪贴板权限')
    }
  }

  const generate = async () => {
    setBusy(true)
    setError('')
    setFilled(false)
    try {
      const result = (await browser.runtime.sendMessage({ type: 'GENERATE_GREETING', job })) as
        | (Partial<GreetingResult> & { error?: string })
        | undefined
      if (!mountedRef.current) return
      if (result?.error) {
        setError(result.error)
        return
      }
      if (!result?.text) {
        setError('没有拿到内容，请检查桌面端设置里的模型配置')
        return
      }
      setGreeting(result.text)
      setAssessment(result.assessment ?? null)
      setViolations(result.violations ?? [])
    } catch (err) {
      if (!mountedRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  /** 把生成结果填进页面上打开的沟通窗口 */
  const fillIntoChat = async () => {
    if (!greeting) return
    setError('')
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      if (!tab?.id) return
      const res = (await browser.tabs.sendMessage(tab.id, { type: 'INSERT_TEXT', text: greeting })) as
        | { ok?: boolean }
        | undefined
      if (!res?.ok) {
        setError('当前页面未找到可编辑输入框，请先打开沟通窗口后再试')
        return
      }
      setFilled(true)
      schedule(() => setFilled(false), 1500)
    } catch {
      setError('当前页面未找到可编辑输入框，请先打开沟通窗口后再试')
    }
  }

  return (
    <>
      <header className="flex flex-col gap-1.5 border-b border-line pb-3.5">
        <div className="flex items-baseline justify-between gap-2">
          <h1 className="text-[17px] font-semibold leading-snug tracking-[-0.01em] text-body">
            {job.title || '未命名岗位'}
          </h1>
          {job.salary && <span className="shrink-0 text-[15px] font-semibold text-accent tabular-nums">{job.salary}</span>}
        </div>
        {job.company && <p className="text-[14px] text-body2">{job.company}</p>}
        {job.meta.length > 0 && (
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {job.meta.map((item) => (
              <li
                key={item}
                className="rounded-md border border-line bg-surface px-2 py-0.5 text-[12px] text-muted"
              >
                {item}
              </li>
            ))}
          </ul>
        )}
      </header>

      <section className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <SectionTitle className="inline-flex items-center gap-1.5">
            <IconSparkles size={14} className="text-accent" />
            打招呼语
          </SectionTitle>
          <Button
            size="sm"
            variant={greeting ? 'ghost' : 'primary'}
            onClick={() => void generate()}
            disabled={busy || !modelReady}
            title={modelReady ? '' : '请先在桌面端「设置 → 模型提供商」添加平台并选择默认模型'}
          >
            <IconSparkles size={13} />
            {busy ? '生成中…' : greeting ? '重新生成' : '生成'}
          </Button>
        </div>

        {greeting ? (
          <>
            {assessment && (
              <div
                className={cn(
                  'flex flex-col gap-1 rounded-xl border px-3 py-2.5',
                  assessment.level === 'low' ? 'border-danger/30 bg-danger-soft' : 'border-line bg-surface',
                )}
              >
                <div className="flex items-center gap-2">
                  <Badge
                    tone={
                      assessment.level === 'high' ? 'success' : assessment.level === 'medium' ? 'accent' : 'danger'
                    }
                  >
                    {assessment.level === 'high' ? '匹配度高' : assessment.level === 'medium' ? '方向相关' : '技术栈差距较大'}
                  </Badge>
                </div>
                {assessment.gaps.length > 0 && <Hint>简历缺口：{assessment.gaps.join('、')}</Hint>}
                {assessment.transferable.length > 0 && <Hint>可迁移能力：{assessment.transferable.join('、')}</Hint>}
                {assessment.level === 'low' && <Hint>已按「诚实自荐」方式生成，不虚构未具备的经历。</Hint>}
                {violations.length > 0 && (
                  <p className="inline-flex items-start gap-1.5 text-[12px] text-danger">
                    <IconAlert size={14} className="mt-0.5 shrink-0" />
                    <span>重写后仍提及 {violations.join('、')}，发送前建议手动核对。</span>
                  </p>
                )}
              </div>
            )}
            <Description>{greeting}</Description>
            <div className="flex items-center gap-2">
              <Button onClick={() => void copyGreeting()}>
                {copiedGreeting ? <IconCheck size={14} className="text-success" /> : <IconCopy size={14} />}
                {copiedGreeting ? '已复制' : '复制'}
              </Button>
              <Button variant="primary" onClick={() => void fillIntoChat()}>
                {filled ? <IconCheck size={14} /> : <IconSend size={14} />}
                {filled ? '已填入' : '填入沟通窗口'}
              </Button>
            </div>
          </>
        ) : (
          <Hint>
            {busy
              ? '正在结合你的简历与当前岗位要求生成打招呼语…'
              : modelReady
                ? '结合「我的」里的简历与当前岗位描述，生成一句真诚且有针对性的打招呼语。'
                : '尚未配置可用模型：请先在桌面端「设置 → 模型提供商」中添加平台并选择默认模型。'}
          </Hint>
        )}

        {error && <Notice kind="error">{error}</Notice>}
      </section>

      <section className="flex flex-col gap-2">
        <SectionTitle>职位描述</SectionTitle>
        {job.description ? (
          <Description>{job.description}</Description>
        ) : (
          <Description muted>这一页没有解析到职位描述。</Description>
        )}
      </section>

      {job.tags.length > 0 && (
        <section className="flex flex-col gap-2">
          <SectionTitle>福利 / 标签</SectionTitle>
          <ul className="flex flex-wrap gap-1.5">
            {job.tags.map((tag) => (
              <li key={tag} className="rounded-md bg-surface2 px-2.5 py-0.5 text-[12px] text-body2">
                {tag}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mt-auto flex items-center gap-2 border-t border-line pt-3">
        <Button variant="primary" size="sm" onClick={onRefresh}>
          <IconRefresh size={13} />
          刷新
        </Button>
        <Button size="sm" onClick={() => void copyAll()}>
          {copiedAll ? <IconCheck size={13} className="text-success" /> : <IconCopy size={13} />}
          {copiedAll ? '已复制' : '复制全文'}
        </Button>
        <span className="ml-auto text-[12px] text-muted tabular-nums">
          {new Date(job.extractedAt).toLocaleTimeString()}
        </span>
      </div>
    </>
  )
}
