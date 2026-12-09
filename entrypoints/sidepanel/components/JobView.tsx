import { useEffect, useRef, useState } from 'react'

import {
  api,
  type Assessment,
  type GreetOptions,
  type GreetTone,
  type GreetingResult,
  type Job,
  type JobStage,
} from '@/lib/api.ts'
import type { JobInfo } from '@/lib/jobdesk/messages.ts'
import { jobId } from '@/lib/jobdesk/url.ts'
import { describeFetchError } from '@/lib/errors.ts'
import { Badge, Button, Description, Hint, Notice, SectionTitle, SourceBadge, cn } from '../ui'
import { IconAlert, IconCheck, IconCopy, IconRefresh, IconSend, IconSparkles } from '../ui/icons.tsx'

const TONE_PILLS: { value: '' | GreetTone; label: string }[] = [
  { value: '', label: '默认' },
  { value: 'professional', label: '专业' },
  { value: 'enthusiastic', label: '积极' },
  { value: 'concise', label: '精炼' },
  { value: 'story', label: '成果' },
]

const STAGE_PILLS: { value: JobStage; label: string }[] = [
  { value: '', label: '仅浏览' },
  { value: 'saved', label: '待投递' },
  { value: 'greeted', label: '已打招呼' },
  { value: 'applied', label: '已投递' },
  { value: 'interviewing', label: '面试中' },
  { value: 'offer', label: 'Offer' },
  { value: 'rejected', label: '已挂' },
  { value: 'ignored', label: '不合适' },
]

function assessmentFromSaved(saved?: Job | null): Assessment | null {
  if (!saved?.matchLevel) return null
  return {
    level: saved.matchLevel,
    gaps: saved.matchGaps ?? [],
    transferable: saved.matchTransferable ?? [],
  }
}

interface Props {
  job: JobInfo
  savedJob?: Job | null
  onRefresh: () => void
  onGenerated?: () => void
  modelReady: boolean
  /** 桌面端连不上：与「模型没配好」是两回事，提示文案必须分开 */
  modelOffline: boolean
}

export function JobView({ job, savedJob, onRefresh, onGenerated, modelReady, modelOffline }: Props) {
  const [copiedAll, setCopiedAll] = useState(false)
  const [copiedGreeting, setCopiedGreeting] = useState(false)
  const [greeting, setGreeting] = useState(() => savedJob?.lastGreeting?.trim() ?? '')
  const [variants, setVariants] = useState<string[]>(() => {
    const initial = savedJob?.lastGreeting?.trim() ?? ''
    return initial ? [initial] : []
  })
  const [activeVariant, setActiveVariant] = useState(0)
  const [tone, setTone] = useState<'' | GreetTone>('')
  const [multiVariant, setMultiVariant] = useState(false)
  const [variantTouched, setVariantTouched] = useState(false)
  const [assessment, setAssessment] = useState<Assessment | null>(() => assessmentFromSaved(savedJob))
  const [assessFailed, setAssessFailed] = useState(false)
  const [violations, setViolations] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [filled, setFilled] = useState(false)
  const [stage, setStage] = useState<JobStage>(() => savedJob?.stage ?? '')
  const [note, setNote] = useState(() => savedJob?.note ?? '')
  const [noteSaved, setNoteSaved] = useState(false)
  // 阶段与备注各用独立忙碌位：共用一个会让先完成的操作清零对方的忙碌，旧阶段请求随后失败回滚覆盖新选择
  const [stageBusy, setStageBusy] = useState(false)
  const [noteBusy, setNoteBusy] = useState(false)
  const [progressError, setProgressError] = useState('')
  const stageSeqRef = useRef(0)
  const noteSavingRef = useRef(false)
  const mountedRef = useRef(true)
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  const generatedLocallyRef = useRef(false)
  // 用户正在编辑备注 / 已手选阶段时，不能再用 savedJob 的旧快照回填。
  const noteDirtyRef = useRef(false)
  const stageTouchedRef = useRef(false)
  // 备注最新值镜像：组件卸载（切标签页按 job.url 换 key 重挂载）时补存未失焦的草稿
  const noteRef = useRef(note)
  noteRef.current = note

  useEffect(() => {
    mountedRef.current = true
    void api
      .getSettings()
      .then((res) => {
        if (!mountedRef.current || !res?.greetPrefs) return
        setMultiVariant((res.greetPrefs.defaultVariants ?? 1) > 1)
      })
      .catch(() => {})
    return () => {
      mountedRef.current = false
      for (const id of timersRef.current) clearTimeout(id)
      timersRef.current = []
      // 未失焦就切走标签页时 onBlur 不会触发：卸载时把未保存的备注交给 background 离线队列补存
      //（直连 api 在桌面端离线时直接失败即丢；队列落袋后恢复自动补传）
      if (noteDirtyRef.current) {
        void browser.runtime
          .sendMessage({ type: 'UPDATE_JOB_NOTE', jobId: jobId(job.url), note: noteRef.current })
          .catch(() => {})
      }
    }
    // job 只在挂载时取一次（父级按 job.url 换 key 重挂载），无需进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // savedJob 常晚于挂载才到（jobs 初值是空数组，App 用 key={job.url} 重挂载），
  // 所以阶段与备注要在这里回填。用户正在编辑备注 / 已手选阶段时不能回填，
  // 否则会用旧快照覆盖草稿，失焦保存时把已有备注静默写空。
  useEffect(() => {
    if (!savedJob) return
    if (!stageTouchedRef.current) setStage(savedJob.stage ?? '')
    if (!noteDirtyRef.current) setNote(savedJob.note ?? '')
  }, [savedJob])

  useEffect(() => {
    if (generatedLocallyRef.current || busy) return

    const savedText = savedJob?.lastGreeting?.trim() ?? ''
    const savedAssessment = assessmentFromSaved(savedJob)
    if (savedText || savedAssessment) {
      setGreeting(savedText)
      setVariants(savedText ? [savedText] : [])
      setActiveVariant(0)
      setAssessment(savedAssessment)
    }
  }, [savedJob, busy])

  const activeGreeting = variants[activeVariant] ?? greeting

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
    if (!activeGreeting) return
    try {
      await navigator.clipboard.writeText(activeGreeting)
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
    setCopiedGreeting(false)
    try {
      const options: GreetOptions = {}
      if (tone) options.tone = tone
      if (multiVariant) {
        options.variants = 3
      } else if (variantTouched) {
        options.variants = 1
      }

      const result = (await browser.runtime.sendMessage({
        type: 'GENERATE_GREETING',
        job,
        options: Object.keys(options).length > 0 ? options : undefined,
      })) as (Partial<GreetingResult> & { error?: string }) | undefined
      if (!mountedRef.current) return
      if (result?.error) {
        setError(result.error)
        return
      }
      const nextVariants = (result?.variants ?? []).filter((item) => Boolean(item?.trim()))
      const primary = result?.text || nextVariants[0] || ''
      if (!primary) {
        setError('没有拿到内容，请检查桌面端设置里的模型配置')
        return
      }
      generatedLocallyRef.current = true
      setGreeting(primary)
      setVariants(nextVariants.length > 0 ? nextVariants : [primary])
      setActiveVariant(0)
      setAssessment(result?.assessment?.level ? result.assessment : null)
      setAssessFailed(Boolean(result?.assessment?.failed))
      setViolations(result?.violations ?? [])
      onGenerated?.()
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setError(describeFetchError(msg) || msg)
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const fillIntoChat = async () => {
    if (!activeGreeting) return
    setError('')
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      if (!tab?.id) return
      // 点击时刻的活动标签页可能已切走（侧栏 200ms 防抖未重挂载）：必须仍是生成文案对应的岗位页才填，
      // 否则会把甲岗位的打招呼语填进乙 HR 会话输入框
      if (jobId(tab.url ?? '') !== jobId(job.url)) {
        setError('当前标签页已切换，请回到该岗位的沟通页面再点「填入」')
        return
      }
      const res = (await browser.tabs.sendMessage(tab.id, { type: 'INSERT_TEXT', text: activeGreeting, jobId: jobId(job.url) })) as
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

  const changeStage = async (next: JobStage) => {
    if (next === stage) return
    const prev = stage
    const seq = ++stageSeqRef.current
    stageTouchedRef.current = true
    setStage(next)
    setStageBusy(true)
    setProgressError('')
    try {
      // 经 background 离线队列：桌面端离线先落袋，恢复后自动补传；拿不到 queued 确认才回滚
      const res = (await browser.runtime.sendMessage({
        type: 'UPDATE_JOB_STAGE',
        jobId: jobId(job.url),
        stage: next,
      })) as { queued?: boolean; error?: string } | undefined
      if (!res?.queued) throw new Error(res?.error || '保存失败，请重试')
      onGenerated?.()
    } catch (err) {
      // 只有仍是最新一次选择、且界面还停在本次乐观值时才回滚，旧失败不能覆盖较新的选择
      if (stageSeqRef.current === seq) {
        setStage((current) => (current === next ? prev : current))
        setProgressError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (stageSeqRef.current === seq) setStageBusy(false)
    }
  }

  const saveNote = async () => {
    // 保存中再次失焦不叠发：完成后若期间又改了内容，finally 里用最新值补一轮
    if (noteSavingRef.current) return
    // 没改过就不提交：savedJob 未及时到达时，空草稿会把已有备注写空
    if (!noteDirtyRef.current) return
    const captured = noteRef.current
    if (captured === (savedJob?.note ?? '')) {
      noteDirtyRef.current = false
      return
    }
    noteSavingRef.current = true
    setNoteBusy(true)
    setProgressError('')
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'UPDATE_JOB_NOTE',
        jobId: jobId(job.url),
        note: captured,
      })) as { queued?: boolean; error?: string } | undefined
      if (!res?.queued) throw new Error(res?.error || '保存失败，请重试')
      // 保存期间继续编辑过：不能清 dirty 标记（否则后续失焦因未 dirty 直接返回，新内容被服务端旧值覆盖）
      if (noteRef.current === captured) {
        noteDirtyRef.current = false
        setNoteSaved(true)
      }
      onGenerated?.()
    } catch (err) {
      setProgressError(err instanceof Error ? err.message : String(err))
    } finally {
      noteSavingRef.current = false
      setNoteBusy(false)
      if (noteDirtyRef.current && noteRef.current !== captured) void saveNote()
    }
  }

  return (
    <>
      <header className="flex flex-col gap-1.5 border-b border-line pb-3.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <SourceBadge source={job.source} />
            <h1 className="text-[17px] font-semibold leading-snug tracking-[-0.01em] text-body">
              {job.title || '未命名岗位'}
            </h1>
          </div>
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

      <section className="flex flex-col gap-2 rounded-xl border border-line bg-surface px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <SectionTitle>求职进度</SectionTitle>
          {stage !== '' && <Badge tone="accent">{STAGE_PILLS.find((item) => item.value === stage)?.label}</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="求职阶段">
          {STAGE_PILLS.map((pill) => {
            const active = stage === pill.value
            return (
              <button
                key={pill.label}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={stageBusy}
                onClick={() => void changeStage(pill.value)}
                className={cn(
                  'h-6 rounded-full px-2 text-[11.5px] transition-colors duration-150 disabled:opacity-45',
                  active
                    ? 'bg-accent text-accent-fg font-medium'
                    : 'border border-line bg-canvas text-muted hover:text-body',
                )}
              >
                {pill.label}
              </button>
            )
          })}
        </div>
        <label className="flex flex-col gap-1">
          <span className="flex items-center justify-between text-[12px] text-muted">
            <span>备注</span>
            {noteSaved && <span className="text-success">已保存</span>}
          </span>
          <textarea
            value={note}
            rows={2}
            onChange={(event) => {
              noteDirtyRef.current = true
              setNote(event.target.value)
              setNoteSaved(false)
            }}
            onBlur={() => void saveNote()}
            placeholder="HR 反馈、面试题、下次跟进…"
            className="w-full resize-y rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-[12.5px] leading-relaxed text-body placeholder:text-muted/70 focus:border-accent/40 focus:outline-none"
          />
        </label>
        {progressError && <Notice kind="error">{progressError}</Notice>}
      </section>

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
            title={
              modelOffline
                ? '桌面端未运行：启动 JobDesk 桌面端后即可生成'
                : modelReady
                  ? ''
                  : '请先在桌面端「设置 → 模型提供商」添加平台并选择默认模型'
            }
          >
            <IconSparkles size={13} />
            {busy ? '生成中…' : greeting ? '重新生成' : '生成'}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <div
            className="inline-flex flex-wrap items-center gap-1"
            role="radiogroup"
            aria-label="打招呼语风格"
          >
            {TONE_PILLS.map((pill) => {
              const active = tone === pill.value
              return (
                <button
                  key={pill.label}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={busy}
                  onClick={() => setTone(pill.value)}
                  className={cn(
                    'h-6 rounded-full px-2 text-[11.5px] transition-colors duration-150 disabled:opacity-45',
                    active
                      ? 'bg-accent text-accent-fg font-medium'
                      : 'border border-line bg-surface text-muted hover:text-body',
                  )}
                >
                  {pill.label}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            aria-pressed={multiVariant}
            disabled={busy}
            onClick={() => {
              setVariantTouched(true)
              setMultiVariant((prev) => !prev)
            }}
            className={cn(
              'ml-auto h-6 rounded-full px-2.5 text-[11.5px] transition-colors duration-150 disabled:opacity-45',
              multiVariant
                ? 'border border-accent/40 bg-accent-soft font-medium text-accent'
                : 'border border-line bg-surface text-muted hover:text-body',
            )}
          >
            3 个版本
          </button>
        </div>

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

        {/* 评估失败：只说清楚发生了什么，不伪造一个匹配度 */}
        {assessFailed && (
          <p className="inline-flex items-start gap-1.5 text-[12px] text-muted">
            <IconAlert size={14} className="mt-0.5 shrink-0" />
            <span>本次未能评估匹配度（模型没返回结果），已按通用方式生成，库里的匹配度未改动。</span>
          </p>
        )}

        {activeGreeting ? (
          <>
            {variants.length > 1 && (
              <div
                role="tablist"
                aria-label="打招呼语版本对比"
                className="flex items-center gap-1 rounded-lg border border-line bg-surface p-0.5"
              >
                {variants.map((_, idx) => {
                  const selected = idx === activeVariant
                  return (
                    <button
                      key={idx}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => {
                        setActiveVariant(idx)
                        setCopiedGreeting(false)
                        setFilled(false)
                      }}
                      className={cn(
                        'flex-1 rounded-md py-1 text-[12px] transition-colors duration-150',
                        selected
                          ? 'bg-canvas font-medium text-body shadow-[var(--shadow-sm)]'
                          : 'text-muted hover:text-body',
                      )}
                    >
                      版本 {idx + 1}
                    </button>
                  )
                })}
              </div>
            )}
            <Description>{activeGreeting}</Description>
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
              : modelOffline
                ? '桌面端未运行：启动 JobDesk 桌面端后即可生成打招呼语。'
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
