import { useEffect, useState } from 'react'

import { SaveSettings, Settings } from '../bindings/jobdesk/updateapi'
import type { GreetPrefs, Settings as AppSettings } from '../bindings/jobdesk/internal/appcfg/models'
import { Button, Notice, PageHeader, SegmentedControl, SettingGroup, SettingRow, TextArea, TextInput, cn } from './ui'
import { IconCheck, IconRefresh } from './ui/icons'

type GreetTone = 'professional' | 'enthusiastic' | 'concise' | 'story'

const DEFAULT_PREFS: GreetPrefs = {
  tone: 'professional',
  maxChars: 120,
  extraNote: '',
  customPrompt: '',
  defaultVariants: 1,
}

const TONE_OPTIONS: {
  value: GreetTone
  label: string
  desc: string
}[] = [
  {
    value: 'professional',
    label: '沉稳专业',
    desc: '克制理性、平实专业，以事实与岗位匹配度为核心。',
  },
  {
    value: 'enthusiastic',
    label: '积极主动',
    desc: '表达对岗位与团队的真诚兴趣，语气大方但不浮夸。',
  },
  {
    value: 'concise',
    label: '精炼短句',
    desc: '去修饰、直奔重点，适合快节奏 HR 快速扫读。',
  },
  {
    value: 'story',
    label: '项目成果导向',
    desc: '优先亮出简历中真实可核验的项目落地结果与数据。',
  },
]

const MAX_CHARS_OPTIONS = [
  { value: '80', label: '80 字' },
  { value: '120', label: '120 字' },
  { value: '180', label: '180 字' },
]

const VARIANT_OPTIONS = [
  { value: '1', label: '1 条' },
  { value: '3', label: '3 条对比' },
]

function normalizePrefs(raw?: GreetPrefs | null): GreetPrefs {
  const tone = (['professional', 'enthusiastic', 'concise', 'story'] as const).includes(raw?.tone as GreetTone)
    ? (raw!.tone as GreetTone)
    : DEFAULT_PREFS.tone
  const maxChars = raw?.maxChars && raw.maxChars >= 60 && raw.maxChars <= 240 ? raw.maxChars : DEFAULT_PREFS.maxChars
  const defaultVariants = raw?.defaultVariants && raw.defaultVariants >= 1 && raw.defaultVariants <= 3
    ? raw.defaultVariants
    : DEFAULT_PREFS.defaultVariants

  return {
    tone,
    maxChars,
    extraNote: raw?.extraNote ?? '',
    customPrompt: raw?.customPrompt ?? '',
    defaultVariants,
  }
}

function nearestMaxCharsOption(maxChars: number): string {
  if (maxChars <= 100) return '80'
  if (maxChars >= 150) return '180'
  return '120'
}

export default function GreetSettings() {
  // 保存前总重新拉取最新设置（见 persist），这里只保留写回执、不再读本地快照做 base
  const [, setSettings] = useState<AppSettings | null>(null)
  const [prefs, setPrefs] = useState<GreetPrefs>(DEFAULT_PREFS)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)

  useEffect(() => {
    void Settings()
      .then((value) => {
        setSettings(value)
        setPrefs(normalizePrefs(value.greetPrefs))
        setLoaded(true)
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err ?? '')
        setStatus({ text: `读取打招呼语偏好失败：${msg || '无法连接本地服务'}`, error: true })
        setLoaded(true)
      })
  }, [])

  const persist = async (nextPrefs: GreetPrefs, okText: string) => {
    if (!loaded) return
    setBusy(true)
    setStatus(null)
    try {
      // 子页被保活、settings 可能是首次挂载的过期快照：整对象保存前必须重新拉取最新设置再合并本页字段，
      // 否则返回本页点保存会把其它子页刚改的主题/规则/更新偏好静默回滚
      const base = await Settings()
      const cleaned: GreetPrefs = {
        ...nextPrefs,
        extraNote: nextPrefs.extraNote.trim(),
        customPrompt: nextPrefs.customPrompt.trim(),
      }
      const nextSettings: AppSettings = { ...base, greetPrefs: cleaned }
      await SaveSettings(nextSettings)
      setSettings(nextSettings)
      setPrefs(cleaned)
      setStatus({ text: okText })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '')
      setStatus({ text: `保存失败：${msg || '无法连接本地服务'}`, error: true })
    } finally {
      setBusy(false)
    }
  }

  const save = () => void persist(prefs, '打招呼语偏好已保存，扩展侧边栏下次生成时自动生效。')

  const resetDefaults = () => void persist(DEFAULT_PREFS, '已恢复默认打招呼语偏好并保存。')

  const variantChoice = prefs.defaultVariants > 1 ? '3' : '1'

  return (
    <>
      <PageHeader
        title="打招呼语"
        description="定制生成风格、字数与补充信息，并同步到浏览器扩展。"
      />

      {status && <Notice kind={status.error ? 'error' : 'ok'}>{status.text}</Notice>}

      <section className="@container flex flex-col gap-3">
        <div className="flex flex-col gap-0.5 px-1">
          <h3 className="text-[13px] font-semibold text-body2">表达风格</h3>
          <p className="text-[13px] text-muted">选择默认语气；在扩展侧边栏中也可以按单次岗位临时切换。</p>
        </div>

        <div className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-4" role="radiogroup" aria-label="打招呼语风格">
          {TONE_OPTIONS.map((option) => {
            const active = prefs.tone === option.value
            return (
              <label
                key={option.value}
                className={cn(
                  'group flex cursor-pointer flex-col gap-2 rounded-2xl p-3.5 text-left transition-all duration-150 focus-within:ring-2 focus-within:ring-accent active:scale-[0.99]',
                  active
                    ? 'bg-accent-soft/55 ring-2 ring-accent'
                    : 'bg-surface hover:bg-surface2/80',
                  busy && 'opacity-60',
                )}
              >
                <input
                  type="radio"
                  name="greet-tone"
                  value={option.value}
                  checked={active}
                  disabled={busy}
                  onChange={() => setPrefs((prev) => ({ ...prev, tone: option.value }))}
                  className="sr-only"
                />
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[14px] font-semibold text-body">{option.label}</span>
                    <span className="text-[12.5px] leading-snug text-muted">{option.desc}</span>
                  </div>
                  <span
                    className={cn(
                      'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-colors',
                      active ? 'bg-accent text-accent-fg' : 'bg-surface2',
                    )}
                  >
                    {active && <IconCheck size={10.5} strokeWidth={2.75} />}
                  </span>
                </div>
              </label>
            )
          })}
        </div>
      </section>

      <SettingGroup title="输出长度与对比模式">
        <SettingRow
          title="字数上限偏好"
          description="单条目标长度（含标点），建议 120 字以内。"
          control={
            <SegmentedControl
              value={nearestMaxCharsOption(prefs.maxChars)}
              options={MAX_CHARS_OPTIONS}
              disabled={busy}
              onChange={(val) => setPrefs((prev) => ({ ...prev, maxChars: Number(val) }))}
            />
          }
        />
        <SettingRow
          title="默认生成条数"
          description="一次生成三个不同角度的版本。"
          control={
            <SegmentedControl
              value={variantChoice}
              options={VARIANT_OPTIONS}
              disabled={busy}
              onChange={(val) => setPrefs((prev) => ({ ...prev, defaultVariants: Number(val) }))}
            />
          }
        />
      </SettingGroup>

      <SettingGroup
        title="个人固定补充信息"
        description="每次生成时自动融入，例如到岗时间、期望城市。"
      >
        <div className="p-4">
          <TextInput
            className="bg-canvas shadow-[var(--shadow-xs)]"
            value={prefs.extraNote}
            disabled={busy}
            onChange={(event) => setPrefs((prev) => ({ ...prev, extraNote: event.target.value }))}
          />
        </div>
      </SettingGroup>

      <SettingGroup
        title="自定义补充指令（可选）"
        description="附加个性化的表达或提问要求；不会编造简历外的经历。"
      >
        <div className="flex flex-col gap-3 p-4">
          <TextArea
            className="min-h-[110px] bg-canvas text-[13.5px] leading-relaxed shadow-[var(--shadow-xs)]"
            value={prefs.customPrompt}
            disabled={busy}
            onChange={(event) => setPrefs((prev) => ({ ...prev, customPrompt: event.target.value }))}
          />
          <div className="flex items-center justify-end gap-2">
            <Button onClick={resetDefaults} disabled={busy || !loaded}>
              <IconRefresh size={14} />
              恢复默认
            </Button>
            <Button variant="primary" onClick={save} disabled={busy || !loaded}>
              {busy ? '保存中…' : '保存偏好'}
            </Button>
          </div>
        </div>
      </SettingGroup>
    </>
  )
}
