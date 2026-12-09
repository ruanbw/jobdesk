import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import {
  DEFAULT_BASE_URL,
  DEFAULT_FILTER_RULES,
  api,
  getSettings,
  normalizeBaseUrl,
  normalizeFilterRules,
  saveFilterRules,
  saveSettings,
  syncFilterRulesFromApp,
  watchFilterRulesChanges,
  type FilterRules,
} from '@/lib/api.ts'
import { MAX_MIN_SALARY_K } from '@/lib/jobdesk/filter.ts'
import { saveTheme, syncThemeFromApp, watchThemeChanges, type Theme } from '@/lib/theme.ts'
import { Button, Notice, cn } from '@/entrypoints/sidepanel/ui'
import { BrandMark, IconCheck, IconMonitor, IconMoon, IconSun } from '@/entrypoints/sidepanel/ui/icons.tsx'

const THEME_OPTIONS: { value: Theme; label: string; desc: string; icon: ReactNode }[] = [
  { value: 'auto', label: '跟随系统', desc: '自动匹配系统外观', icon: <IconMonitor size={15} /> },
  { value: 'light', label: '浅色', desc: '清爽明亮纸面', icon: <IconSun size={15} /> },
  { value: 'dark', label: '深色', desc: '低眩光石墨深色', icon: <IconMoon size={15} /> },
]

function ThemePreview({ mode }: { mode: Theme }) {
  if (mode === 'auto') {
    return (
      <div className="flex h-[68px] w-full overflow-hidden rounded-lg border border-line">
        <div className="flex w-1/2 bg-[#ffffff]">
          <div className="flex flex-1 flex-col gap-1.5 p-2">
            <span className="h-1.5 w-10 rounded bg-[#14171f]/80" />
            <span className="h-1.5 w-14 rounded bg-[#e5e7ec]" />
            <span className="mt-auto h-2.5 w-8 rounded bg-[#0d9488]" />
          </div>
        </div>
        <div className="flex w-1/2 border-l border-line bg-[#13161b]">
          <div className="flex flex-1 flex-col gap-1.5 p-2">
            <span className="h-1.5 w-10 rounded bg-[#eceff4]/85" />
            <span className="h-1.5 w-14 rounded bg-[#272d38]" />
            <span className="mt-auto h-2.5 w-8 rounded bg-[#2dd4bf]" />
          </div>
        </div>
      </div>
    )
  }

  const dark = mode === 'dark'
  return (
    <div
      className={cn(
        'flex h-[68px] w-full flex-col gap-1.5 overflow-hidden rounded-lg border p-2.5',
        dark ? 'border-[#272d38] bg-[#13161b]' : 'border-[#e5e7ec] bg-[#ffffff]',
      )}
    >
      <span className={cn('h-1.5 w-14 rounded', dark ? 'bg-[#eceff4]/85' : 'bg-[#14171f]/80')} />
      <span className={cn('h-1.5 w-20 rounded', dark ? 'bg-[#272d38]' : 'bg-[#e5e7ec]')} />
      <div className="mt-auto flex items-center gap-1.5">
        <span className={cn('h-2.5 w-9 rounded', dark ? 'bg-[#2dd4bf]' : 'bg-[#0d9488]')} />
        <span className={cn('h-2.5 w-7 rounded border', dark ? 'border-[#374050]' : 'border-[#d1d5df]')} />
      </div>
    </div>
  )
}

function ToggleSwitch({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors duration-200',
        checked ? 'bg-accent' : 'bg-line-strong hover:bg-muted/50',
        disabled && 'pointer-events-none opacity-45',
      )}
    >
      <span
        className={cn(
          'pointer-events-none inline-block h-[16px] w-[16px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.22)] transition-transform duration-200',
          checked ? 'translate-x-[19px]' : 'translate-x-[3px]',
        )}
      />
    </button>
  )
}

function splitTokens(raw: string): string[] {
  return raw
    .split(/[,，、;；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function mergeTokens(existing: string[], raw: string): string[] {
  const next = [...existing]
  const seen = new Set(existing)
  for (const token of splitTokens(raw)) {
    if (seen.has(token)) continue
    seen.add(token)
    next.push(token)
  }
  return next
}

function TagInput({
  label,
  hint,
  placeholder,
  values,
  draft,
  onDraftChange,
  onChange,
  disabled,
}: {
  label: string
  hint: string
  placeholder: string
  values: string[]
  draft: string
  onDraftChange: (draft: string) => void
  onChange: (next: string[]) => void
  disabled?: boolean
}) {
  const commit = () => {
    if (!draft.trim()) return
    onChange(mergeTokens(values, draft))
    onDraftChange('')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault()
      commit()
    } else if (event.key === 'Backspace' && !draft && values.length > 0) {
      onChange(values.slice(0, -1))
    }
  }

  return (
    <div className={cn('flex flex-col gap-1.5', disabled && 'opacity-60')}>
      <span className="text-[13px] font-medium text-body2">{label}</span>
      <div className="flex items-center gap-2">
        <input
          value={draft}
          disabled={disabled}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={commit}
          placeholder={placeholder}
          className="flex-1"
        />
        <Button size="md" disabled={disabled || !draft.trim()} onClick={commit}>
          添加
        </Button>
      </div>
      {values.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {values.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-surface2 px-2.5 py-0.5 text-[12.5px] text-body"
            >
              <span>{item}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`移除 ${item}`}
                onClick={() => onChange(values.filter((v) => v !== item))}
                className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-muted transition-colors hover:bg-danger-soft hover:text-danger"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : (
        <span className="text-[12px] text-muted">当前为空</span>
      )}
      <span className="text-[12px] text-muted">{hint}</span>
    </div>
  )
}

export default function App() {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL)
  const [apiToken, setApiToken] = useState('')
  const [status, setStatus] = useState<{ text: string; kind: 'ok' | 'error' | 'muted' } | null>(null)
  const [themeNotice, setThemeNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [theme, setTheme] = useState<Theme>('auto')

  const [filterRules, setFilterRules] = useState<FilterRules>(() => normalizeFilterRules(DEFAULT_FILTER_RULES))
  const [keywordDraft, setKeywordDraft] = useState('')
  const [companyDraft, setCompanyDraft] = useState('')
  const [filterBusy, setFilterBusy] = useState(false)
  const [filterStatus, setFilterStatus] = useState<{ text: string; kind: 'ok' | 'error' | 'muted' } | null>(null)

  // 用户正在编辑未保存的排雷规则时，storage 监听不得用远端值覆盖草稿
  const filterDirtyRef = useRef(false)
  const editFilterRules = (updater: (prev: FilterRules) => FilterRules) => {
    filterDirtyRef.current = true
    setFilterRules(updater)
  }

  useEffect(() => {
    void getSettings().then((settings) => {
      setBaseUrl(settings.baseUrl)
      setApiToken(settings.token ?? '')
    })
    void syncThemeFromApp().then(setTheme)
    void syncFilterRulesFromApp().then(({ rules }) => {
      if (!filterDirtyRef.current) setFilterRules(rules)
    })
    const unwatchTheme = watchThemeChanges(setTheme)
    const unwatchFilter = watchFilterRulesChanges((rules) => {
      if (filterDirtyRef.current) {
        setFilterStatus({
          text: '桌面端排雷规则已更新；点保存将以当前编辑为准，点重置可放弃当前编辑',
          kind: 'muted',
        })
        return
      }
      setFilterRules(rules)
    })
    return () => {
      unwatchTheme()
      unwatchFilter()
    }
  }, [])

  // 与 lib/api 的归一化共用同一套规则（只接受 http 回环地址、剥掉路径/查询/凭据）：
  // 此前这里接受 https 与任意主机、原样保留路径查询，保存成功但请求永远失败、还可能明文发令牌
  const normalizeBaseUrlInput = (raw: string): string | null => normalizeBaseUrl(raw.trim() || DEFAULT_BASE_URL)

  const onSave = async () => {
    const normalized = normalizeBaseUrlInput(baseUrl)
    if (!normalized) {
      setStatus({ text: '接口地址必须是本机回环 HTTP 地址，例如 http://127.0.0.1:7382（桌面端只监听本机）', kind: 'error' })
      return
    }
    setBaseUrl(normalized)
    try {
      await saveSettings({ baseUrl: normalized, token: apiToken.trim() })
      setStatus({ text: '接口地址已保存', kind: 'ok' })
    } catch (err) {
      setStatus({ text: `保存失败：${err instanceof Error ? err.message : String(err)}`, kind: 'error' })
    }
  }

  const onTest = async () => {
    const normalized = normalizeBaseUrlInput(baseUrl)
    if (!normalized) {
      setStatus({ text: '接口地址必须是本机回环 HTTP 地址，例如 http://127.0.0.1:7382（桌面端只监听本机）', kind: 'error' })
      return
    }
    setBusy(true)
    setStatus({ text: '正在测试连接…', kind: 'muted' })
    try {
      await api.health(normalized, apiToken.trim() || undefined)
      setStatus({ text: 'JobDesk 桌面端在线，数据同步正常', kind: 'ok' })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setStatus({
        text: /Failed to fetch|NetworkError|Load failed/i.test(message)
          ? '连接失败：请确认 JobDesk 桌面端正在运行'
          : `连接失败：${message}`,
        kind: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  const onPickTheme = async (next: Theme) => {
    setTheme(next)
    try {
      const synced = await saveTheme(next)
      setThemeNotice(synced ? '主题已更新并同步至 JobDesk 桌面端' : '主题已保存在本扩展（桌面端未运行，下次启动可同步）')
    } catch (err) {
      setThemeNotice(`主题保存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const onSaveFilterRules = async () => {
    const next = normalizeFilterRules({
      ...filterRules,
      excludeKeywords: mergeTokens(filterRules.excludeKeywords, keywordDraft),
      excludeCompanies: mergeTokens(filterRules.excludeCompanies, companyDraft),
    })
    setKeywordDraft('')
    setCompanyDraft('')
    setFilterRules(next)
    setFilterBusy(true)
    try {
      const { rules, synced } = await saveFilterRules(next)
      filterDirtyRef.current = false
      setFilterRules(rules)
      setFilterStatus({
        text: synced
          ? '排雷规则已保存并同步至 JobDesk 桌面端'
          : '排雷规则已保存在本扩展（桌面端未运行，下次启动可同步）',
        kind: synced ? 'ok' : 'muted',
      })
    } catch (err) {
      setFilterStatus({
        text: `保存失败：${err instanceof Error ? err.message : String(err)}`,
        kind: 'error',
      })
    } finally {
      setFilterBusy(false)
    }
  }

  const onResetFilterRules = async () => {
    const defaults = normalizeFilterRules(DEFAULT_FILTER_RULES)
    setKeywordDraft('')
    setCompanyDraft('')
    setFilterRules(defaults)
    setFilterBusy(true)
    try {
      const { rules, synced } = await saveFilterRules(defaults)
      filterDirtyRef.current = false
      setFilterRules(rules)
      setFilterStatus({
        text: synced ? '已恢复默认排雷规则并同步至桌面端' : '已恢复默认排雷规则，桌面端连上后会同步',
        kind: synced ? 'ok' : 'muted',
      })
    } catch (err) {
      setFilterStatus({
        text: `保存失败：${err instanceof Error ? err.message : String(err)}`,
        kind: 'error',
      })
    } finally {
      setFilterBusy(false)
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-[640px] flex-col gap-6 px-6 py-10 text-[14px]">
      <header className="flex items-center gap-3.5 border-b border-line pb-5">
        <BrandMark size={40} className="shrink-0" />
        <div className="flex flex-col gap-0.5">
          <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-body">JobDesk 扩展设置</h1>
          <p className="text-[14px] text-muted">外观主题与桌面端保持统一，默认字号 14px。</p>
        </div>
      </header>

      {/* 外观设置 */}
      <section className="@container flex flex-col gap-3">
        <div className="flex flex-col gap-0.5 px-0.5">
          <h2 className="text-[13px] font-semibold text-body2">主题模式</h2>
          <p className="text-[13px] text-muted">支持浅色、深色与跟随系统，切换后与桌面端共用同一设置。</p>
        </div>

        <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-3" role="group" aria-label="主题模式">
          {THEME_OPTIONS.map((option) => {
            const active = theme === option.value
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => void onPickTheme(option.value)}
                className={cn(
                  'flex flex-col gap-2.5 rounded-xl border p-3 text-left transition-all duration-150',
                  active
                    ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                    : 'border-line bg-surface hover:border-line-strong hover:bg-surface2/60',
                )}
              >
                <ThemePreview mode={option.value} />
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-body">
                      <span className={active ? 'text-accent' : 'text-muted'}>{option.icon}</span>
                      {option.label}
                    </span>
                    <span className="text-[12px] text-muted">{option.desc}</span>
                  </div>
                  <span
                    className={cn(
                      'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                      active
                        ? 'border-accent bg-accent text-accent-fg'
                        : 'border-line-strong bg-canvas',
                    )}
                  >
                    {active && <IconCheck size={11} strokeWidth={2.5} />}
                  </span>
                </div>
              </button>
            )
          })}
        </div>

        {themeNotice && <Notice kind="ok">{themeNotice}</Notice>}
      </section>

      {/* 列表页筛选与排雷 */}
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-col gap-0.5 px-0.5">
          <h2 className="text-[13px] font-semibold text-body2">列表页筛选与排雷</h2>
          <p className="text-[13px] text-muted">
            在 BOSS 搜索与推荐列表页自动标注已浏览岗位，并按规则灰显或隐藏外包、低薪及低活跃 HR 岗位。
          </p>
        </div>

        <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-[14px] font-medium text-body">启用列表页排雷</span>
              <span className="text-[12.5px] text-muted">关闭后不再标红或折叠排雷岗位，仅保留已看次数统计。</span>
            </div>
            <ToggleSwitch
              label="启用列表页排雷"
              checked={filterRules.enabled}
              onChange={(enabled) => editFilterRules((prev) => ({ ...prev, enabled }))}
            />
          </div>

          <div className="h-px bg-line" />

          <label className={cn('flex flex-col gap-1.5', !filterRules.enabled && 'opacity-60')}>
            <span className="text-[13px] font-medium text-body2">最低期望薪资上限（K）</span>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                max={MAX_MIN_SALARY_K}
                step={1}
                disabled={!filterRules.enabled}
                value={filterRules.minSalaryK}
                onChange={(event) => {
                  // HTML 的 max 对键入值不做约束，这里必须自己夹住上界
                  const val = Math.min(
                    MAX_MIN_SALARY_K,
                    Math.max(0, Math.floor(Number(event.target.value) || 0)),
                  )
                  editFilterRules((prev) => ({ ...prev, minSalaryK: val }))
                }}
                className="w-28"
              />
              <span className="text-[13px] text-muted">K（0 表示不限；日薪 / 面议岗位不误杀）</span>
            </div>
          </label>

          <TagInput
            label="排雷关键词"
            hint="岗位标题、公司名或标签包含任一关键词即标红；支持回车或逗号分隔批量添加。"
            placeholder="例如：外包, 驻场, 劳务派遣, 大小周"
            values={filterRules.excludeKeywords}
            draft={keywordDraft}
            disabled={!filterRules.enabled}
            onDraftChange={(v) => { filterDirtyRef.current = true; setKeywordDraft(v) }}
            onChange={(excludeKeywords) => editFilterRules((prev) => ({ ...prev, excludeKeywords }))}
          />

          <TagInput
            label="黑名单公司"
            hint="公司名包含关键词时直接排雷；支持回车或逗号分隔添加。"
            placeholder="输入要避开的公司名关键词"
            values={filterRules.excludeCompanies}
            draft={companyDraft}
            disabled={!filterRules.enabled}
            onDraftChange={(v) => { filterDirtyRef.current = true; setCompanyDraft(v) }}
            onChange={(excludeCompanies) => editFilterRules((prev) => ({ ...prev, excludeCompanies }))}
          />

          <div className="flex flex-col divide-y divide-line rounded-lg border border-line bg-canvas/50 px-3">
            <div className={cn('flex items-center justify-between gap-4 py-2.5', !filterRules.enabled && 'opacity-60')}>
              <div className="flex flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-body">标记低活跃 HR</span>
                <span className="text-[12px] text-muted">识别「半年前活跃」「近半年活跃」「3月内活跃」等低活跃信号。</span>
              </div>
              <ToggleSwitch
                label="标记低活跃 HR"
                checked={filterRules.hideInactiveHR}
                disabled={!filterRules.enabled}
                onChange={(hideInactiveHR) => editFilterRules((prev) => ({ ...prev, hideInactiveHR }))}
              />
            </div>

            <div className="flex items-center justify-between gap-4 py-2.5">
              <div className="flex flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-body">弱化已浏览岗位</span>
                <span className="text-[12px] text-muted">对已看过的岗位卡片轻微降透明度，减少重复点击。</span>
              </div>
              <ToggleSwitch
                label="弱化已浏览岗位"
                checked={filterRules.dimViewed}
                onChange={(dimViewed) => editFilterRules((prev) => ({ ...prev, dimViewed }))}
              />
            </div>

            <div className={cn('flex items-center justify-between gap-4 py-2.5', !filterRules.enabled && 'opacity-60')}>
              <div className="flex flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-body">默认隐藏排雷岗位</span>
                <span className="text-[12px] text-muted">关闭时仅灰显并打红标，开启后列表页默认折叠隐藏。</span>
              </div>
              <ToggleSwitch
                label="默认隐藏排雷岗位"
                checked={filterRules.autoHideFlagged}
                disabled={!filterRules.enabled}
                onChange={(autoHideFlagged) => editFilterRules((prev) => ({ ...prev, autoHideFlagged }))}
              />
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <Button variant="primary" disabled={filterBusy} onClick={() => void onSaveFilterRules()}>
              {filterBusy ? '保存中…' : '保存排雷规则'}
            </Button>
            <Button disabled={filterBusy} onClick={() => void onResetFilterRules()}>
              恢复默认
            </Button>
          </div>

          {filterStatus && <Notice kind={filterStatus.kind}>{filterStatus.text}</Notice>}
        </div>
      </section>

      {/* 连接设置 */}
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-col gap-0.5 px-0.5">
          <h2 className="text-[13px] font-semibold text-body2">本机桌面端连接</h2>
          <p className="text-[13px] text-muted">
            岗位与简历只保存在这台电脑上，由桌面端统一管理。
          </p>
        </div>

        <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-body2">桌面端地址</span>
            <input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={DEFAULT_BASE_URL}
            />
            <span className="text-[12px] text-muted">默认地址即可，通常无需修改。</span>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-body2">连接令牌</span>
            <input
              type="password"
              autoComplete="off"
              value={apiToken}
              onChange={(event) => setApiToken(event.target.value)}
              placeholder="填桌面端「设置」里的连接令牌"
            />
            <span className="text-[12px] text-muted">
              桌面端会拒绝没有令牌的本机调用（保护简历与模型额度）。令牌在桌面端「设置 → 连接」中复制，填好要点「保存设置」。
            </span>
          </label>

          <div className="flex items-center gap-2.5">
            <Button variant="primary" onClick={() => void onSave()}>
              保存设置
            </Button>
            <Button onClick={() => void onTest()} disabled={busy}>
              测试连接
            </Button>
          </div>

          {status && <Notice kind={status.kind}>{status.text}</Notice>}
        </div>
      </section>
    </main>
  )
}
