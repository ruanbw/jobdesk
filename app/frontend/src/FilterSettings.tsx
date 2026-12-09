import { useCallback, useEffect, useState, type KeyboardEvent } from 'react'
import { Events } from '@wailsio/runtime'

import { SaveSettings, Settings } from '../bindings/jobdesk/updateapi'
import type {
  FilterRules as BindingFilterRules,
  Settings as UpdateSettings,
} from '../bindings/jobdesk/internal/appcfg/models'
import { Button, Notice, PageHeader, SettingGroup, SettingRow, Switch, TextInput, cn } from './ui'
import { IconX } from './ui/icons'
import { EVENTS } from './events'

interface NormalizedFilterRules {
  enabled: boolean
  excludeCompanies: string[]
  excludeKeywords: string[]
  minSalaryK: number
  hideInactiveHR: boolean
  dimViewed: boolean
  autoHideFlagged: boolean
}

const DEFAULT_RULES: NormalizedFilterRules = {
  enabled: true,
  excludeCompanies: [],
  excludeKeywords: ['外包', '驻场', '劳务派遣'],
  minSalaryK: 0,
  hideInactiveHR: true,
  dimViewed: true,
  autoHideFlagged: false,
}

function cleanList(items?: string[] | null): string[] {
  if (!Array.isArray(items) || items.length === 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items) {
    const val = raw.trim()
    if (!val || seen.has(val)) continue
    seen.add(val)
    out.push(val)
  }
  return out
}

function normalizeRules(rules?: BindingFilterRules | null): NormalizedFilterRules {
  if (!rules) {
    return {
      ...DEFAULT_RULES,
      excludeCompanies: [...DEFAULT_RULES.excludeCompanies],
      excludeKeywords: [...DEFAULT_RULES.excludeKeywords],
    }
  }
  return {
    enabled: Boolean(rules.enabled),
    excludeCompanies: cleanList(rules.excludeCompanies),
    excludeKeywords: cleanList(rules.excludeKeywords),
    minSalaryK: Math.min(999, Math.max(0, Math.floor(Number(rules.minSalaryK) || 0))),
    hideInactiveHR: Boolean(rules.hideInactiveHR),
    dimViewed: Boolean(rules.dimViewed),
    autoHideFlagged: Boolean(rules.autoHideFlagged),
  }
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

function TagEditor({
  title,
  description,
  placeholder,
  values,
  draft,
  disabled,
  onDraftChange,
  onChange,
}: {
  title: string
  description: string
  placeholder: string
  values: string[]
  draft: string
  disabled?: boolean
  onDraftChange: (value: string) => void
  onChange: (next: string[]) => void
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
    <div className={cn('flex flex-col gap-2.5 px-4 py-3.5', disabled && 'opacity-55')}>
      <div className="flex flex-col gap-0.5">
        <span className="text-[14px] font-medium text-body">{title}</span>
        <span className="text-[13px] leading-snug text-muted">{description}</span>
      </div>

      <div className="flex items-center gap-2">
        <TextInput
          value={draft}
          disabled={disabled}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={commit}
          placeholder={placeholder}
          className="flex-1"
        />
        <Button disabled={disabled || !draft.trim()} onClick={commit}>
          添加
        </Button>
      </div>

      {values.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {values.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 rounded-full bg-surface2 px-2.5 py-1 text-[12.5px] text-body"
            >
              <span>{item}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`移除 ${item}`}
                onClick={() => onChange(values.filter((v) => v !== item))}
                className="inline-flex h-4 w-4 items-center justify-center rounded-full text-muted transition-colors hover:bg-danger-soft hover:text-danger"
              >
                <IconX size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <span className="text-[12.5px] text-muted">暂未配置条目</span>
      )}
    </div>
  )
}

export default function FilterSettings() {
  const [settings, setSettings] = useState<UpdateSettings | null>(null)
  const [rules, setRules] = useState<NormalizedFilterRules>(() => normalizeRules(null))
  const [keywordDraft, setKeywordDraft] = useState('')
  const [companyDraft, setCompanyDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState<{ text: string; kind: 'ok' | 'error' | 'muted' } | null>(null)

  useEffect(() => {
    void Settings()
      .then((value) => {
        setSettings(value)
        setRules(normalizeRules(value.filterRules))
        setLoaded(true)
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err ?? '')
        setStatus({ text: `读取排雷规则失败：${msg || '无法连接本地服务'}`, kind: 'error' })
        setLoaded(true)
      })

    const off = Events.On(EVENTS.settingsFilterRules, (payload: any) => {
      const incoming = payload?.data ?? payload
      if (!incoming || typeof incoming !== 'object') return
      const normalized = normalizeRules(incoming as BindingFilterRules)
      setRules(normalized)
      setSettings((prev) => (prev ? { ...prev, filterRules: normalized } : prev))
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [])

  const persist = useCallback(
    async (nextRules: NormalizedFilterRules, okText = '排雷规则已保存，列表页点击「刷新规则」或重新切换页面即可生效。') => {
      // 数据到达前禁用保存：否则默认值会把服务器上已有的自定义规则覆盖掉
      if (!loaded) return
      const normalized = normalizeRules(nextRules)
      const prevRules = rules
      const prevSettings = settings
      setRules(normalized)
      setSaving(true)
      try {
        // 保活子页快照可能过期：重新拉取最新设置只覆盖 filterRules；先存成功再提交本地状态，失败回滚到保存前
        const base = await Settings()
        const nextSettings: UpdateSettings = { ...base, filterRules: normalized }
        setSettings(nextSettings)
        await SaveSettings(nextSettings)
        setStatus({ text: okText, kind: 'ok' })
      } catch (err) {
        setRules(prevRules)
        setSettings(prevSettings)
        const msg = err instanceof Error ? err.message : String(err ?? '')
        setStatus({ text: `保存失败：${msg || '无法连接本地服务'}`, kind: 'error' })
      } finally {
        setSaving(false)
      }
    },
    [loaded, settings, rules],
  )

  const onSaveClick = async () => {
    const next: NormalizedFilterRules = {
      ...rules,
      excludeKeywords: mergeTokens(rules.excludeKeywords, keywordDraft),
      excludeCompanies: mergeTokens(rules.excludeCompanies, companyDraft),
    }
    setKeywordDraft('')
    setCompanyDraft('')
    await persist(next)
  }

  const onResetClick = async () => {
    setKeywordDraft('')
    setCompanyDraft('')
    await persist(
      {
        ...DEFAULT_RULES,
        excludeCompanies: [...DEFAULT_RULES.excludeCompanies],
        excludeKeywords: [...DEFAULT_RULES.excludeKeywords],
      },
      '已恢复默认排雷规则。',
    )
  }

  return (
    <>
      <PageHeader
        title="列表排雷"
        description="统一管理 BOSS 搜索与推荐列表页的已看标记与排雷规则。"
      />

      <SettingGroup title="开关与展示">
        <SettingRow
          title="启用列表页排雷"
          description="在 BOSS 列表页自动检测外包、低薪、黑名单公司及低活跃 HR 岗位。"
          control={
            <Switch
              label="启用列表页排雷"
              checked={rules.enabled}
              onChange={(enabled) => void persist({ ...rules, enabled }, enabled ? '已开启列表页排雷。' : '已暂停列表页排雷。')}
            />
          }
        />
        <SettingRow
          title="标记低活跃 HR"
          description="识别「半年前活跃」「近半年活跃」「3月内活跃」等低活跃信号并打红标。"
          control={
            <Switch
              label="标记低活跃 HR"
              checked={rules.hideInactiveHR}
              disabled={!rules.enabled}
              onChange={(hideInactiveHR) => void persist({ ...rules, hideInactiveHR })}
            />
          }
        />
        <SettingRow
          title="弱化已浏览岗位"
          description="给看过的岗位标上「已看 N 次」并淡显。"
          control={
            <Switch
              label="弱化已浏览岗位"
              checked={rules.dimViewed}
              onChange={(dimViewed) => void persist({ ...rules, dimViewed })}
            />
          }
        />
        <SettingRow
          title="默认隐藏排雷岗位"
          description="关闭时灰显并打红标；开启后列表页默认折叠隐藏命中岗位。"
          control={
            <Switch
              label="默认隐藏排雷岗位"
              checked={rules.autoHideFlagged}
              disabled={!rules.enabled}
              onChange={(autoHideFlagged) => void persist({ ...rules, autoHideFlagged })}
            />
          }
        />
      </SettingGroup>

      <SettingGroup title="筛选条件">
        <SettingRow
          title="最低期望薪资上限（K）"
          description="岗位月薪上限低于此值时标红，设为 0 表示不限；日薪与面议岗位不会被误杀。"
          className={rules.enabled ? undefined : 'opacity-55'}
          control={
            <div className="flex items-center gap-2">
              <TextInput
                type="number"
                min={0}
                max={999}
                step={1}
                disabled={!rules.enabled}
                value={rules.minSalaryK}
                onChange={(event) => {
                  const val = Math.min(999, Math.max(0, Math.floor(Number(event.target.value) || 0)))
                  setRules((prev) => ({ ...prev, minSalaryK: val }))
                }}
                className="w-24 text-right tabular-nums"
              />
              <span className="text-[13px] text-muted">K</span>
            </div>
          }
        />

        <TagEditor
          title="排雷关键词"
          description="职位名、公司名或福利标签包含任一关键词即标红；支持回车或逗号分隔添加。"
          placeholder="例如：外包, 驻场, 劳务派遣, 大小周"
          values={rules.excludeKeywords}
          draft={keywordDraft}
          disabled={!rules.enabled}
          onDraftChange={setKeywordDraft}
          onChange={(excludeKeywords) => setRules((prev) => ({ ...prev, excludeKeywords }))}
        />

        <TagEditor
          title="黑名单公司"
          description="公司名称包含任一关键词时直接标记为黑名单公司。"
          placeholder="输入要避开的公司名关键词"
          values={rules.excludeCompanies}
          draft={companyDraft}
          disabled={!rules.enabled}
          onDraftChange={setCompanyDraft}
          onChange={(excludeCompanies) => setRules((prev) => ({ ...prev, excludeCompanies }))}
        />
      </SettingGroup>

      <div className="flex items-center gap-2.5">
        <Button variant="primary" disabled={saving || !loaded} onClick={() => void onSaveClick()}>
          {saving ? '保存中…' : '保存排雷规则'}
        </Button>
        <Button disabled={saving || !loaded} onClick={() => void onResetClick()}>
          恢复默认
        </Button>
      </div>

      {status && <Notice kind={status.kind}>{status.text}</Notice>}
    </>
  )
}
