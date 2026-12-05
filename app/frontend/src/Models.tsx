import { useEffect, useMemo, useState } from 'react'

import { Catalog, DeleteProvider, FetchModels, Providers, SaveProvider } from '../bindings/bossapp/dataservice'
import { Provider } from '../bindings/bossapp/internal/store/models'
import { Badge, Button, Card, EmptyState, Field, Notice, PageHeader, Select, TextInput } from './ui'
import { IconCpu, IconEdit, IconEye, IconEyeOff, IconPlus, IconRefresh, IconTrash } from './ui/icons'

interface Preset {
  id: string
  name: string
  kind: string
  baseUrl: string
  env?: string[]
  doc?: string
}

interface Draft {
  id: string
  presetId: string
  name: string
  kind: string
  baseUrl: string
  apiKey: string
  models: string[]
  defaultModel: string
}

const blank: Draft = {
  id: '',
  presetId: '',
  name: '',
  kind: 'openai',
  baseUrl: '',
  apiKey: '',
  models: [],
  defaultModel: '',
}

export default function Models() {
  const [providers, setProviders] = useState<Provider[]>([])
  const [presets, setPresets] = useState<Preset[]>([])
  const [syncedAt, setSyncedAt] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [search, setSearch] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = async () => {
    const [list, catalog] = await Promise.all([Providers(), Catalog()])
    setProviders(list ?? [])
    setPresets((catalog?.providers as Preset[]) ?? [])
    setSyncedAt((catalog?.syncedAt as string) ?? '')
  }

  useEffect(() => {
    void reload().catch(() => {})
  }, [])

  const matched = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return presets.slice(0, 40)
    return presets
      .filter(
        (preset) =>
          preset.name.toLowerCase().includes(needle) ||
          preset.id.toLowerCase().includes(needle) ||
          preset.baseUrl.toLowerCase().includes(needle),
      )
      .slice(0, 40)
  }, [presets, search])

  const pickPreset = (presetId: string) => {
    const preset = presets.find((item) => item.id === presetId)
    if (!preset) return
    setDraft((current) => ({
      ...(current ?? blank),
      presetId: preset.id,
      name: preset.name,
      kind: preset.kind,
      baseUrl: preset.baseUrl,
      models: [],
      defaultModel: '',
    }))
  }

  const edit = (provider: Provider) => {
    setDraft({
      id: provider.id,
      presetId: provider.presetId ?? '',
      name: provider.name,
      kind: provider.kind,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      models: provider.models ?? [],
      defaultModel: provider.defaultModel ?? '',
    })
    setShowKey(false)
    setStatus(null)
  }

  const fetchModels = async () => {
    if (!draft) return
    const { kind, baseUrl, apiKey } = draft
    setBusy(true)
    setStatus(null)
    try {
      const models = (await FetchModels(kind, baseUrl, apiKey)) ?? []
      setDraft((current) => {
        if (!current) return null
        const keepCurrent = current.defaultModel && (models.length === 0 || models.includes(current.defaultModel))
        return { ...current, models, defaultModel: keepCurrent ? current.defaultModel : models[0] || '' }
      })
      setStatus({ text: `已获取 ${models.length} 个模型` })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!draft) return
    if (!draft.baseUrl.trim()) {
      setStatus({ text: 'Base URL 不能为空', error: true })
      return
    }
    setBusy(true)
    try {
      await SaveProvider({ ...draft, updatedAt: 0 })
      await reload()
      setDraft(null)
      setStatus({ text: '平台配置已保存' })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    if (!confirm('删除这个平台配置？')) return
    setBusy(true)
    try {
      await DeleteProvider(id)
      await reload()
      setStatus({ text: '平台配置已删除' })
    } catch (err) {
      setStatus({ text: `删除失败：${err instanceof Error ? err.message : String(err)}`, error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title="模型提供商"
        description={`目录来自 models.dev 快照（${syncedAt || '未同步'}，共 ${presets.length} 个预设），密钥仅保存在本机。`}
        action={
          !draft && (
            <Button
              variant="primary"
              onClick={() => {
                setDraft({ ...blank })
                setShowKey(false)
                setStatus(null)
              }}
            >
              <IconPlus size={15} />
              添加平台
            </Button>
          )
        }
      />

      {status && <Notice kind={status.error ? 'error' : 'ok'}>{status.text}</Notice>}

      {draft ? (
        <Card className="gap-4 p-5">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <h3 className="text-[15px] font-semibold text-body">{draft.id ? '编辑平台配置' : '新增模型平台'}</h3>
            <Button size="sm" variant="subtle" onClick={() => setDraft(null)}>
              返回列表
            </Button>
          </div>

          <Field label={`从预设目录选择（${matched.length}）`}>
            <div className="flex flex-col gap-2">
              <TextInput
                placeholder="搜索平台名称 / ID / Base URL"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <Select value={draft.presetId} onChange={(event) => pickPreset(event.target.value)}>
                <option value="">— 自定义（手动填写 Base URL）—</option>
                {matched.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name} · {preset.kind} · {preset.baseUrl}
                  </option>
                ))}
              </Select>
            </div>
          </Field>

          <div className="grid grid-cols-2 gap-3.5">
            <Field label="显示名称">
              <TextInput
                placeholder="例如 OpenAI / DeepSeek"
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
            <Field label="接口协议">
              <Select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value })}>
                <option value="openai">OpenAI 兼容</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Gemini</option>
              </Select>
            </Field>
          </div>

          <Field label="Base URL">
            <TextInput
              placeholder="https://api.example.com/v1"
              value={draft.baseUrl}
              onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
            />
          </Field>

          <Field label="API Key" hint="本地 Ollama / 代理网关可留空">
            <div className="relative flex items-center">
              <TextInput
                type={showKey ? 'text' : 'password'}
                placeholder="sk-..."
                value={draft.apiKey}
                className="pr-10"
                onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
              />
              <button
                type="button"
                aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                onClick={() => setShowKey((prev) => !prev)}
                className="absolute right-2 flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface2 hover:text-body"
              >
                {showKey ? <IconEyeOff size={15} /> : <IconEye size={15} />}
              </button>
            </div>
          </Field>

          <div className="flex items-center gap-3 pt-1">
            <Button onClick={() => void fetchModels()} disabled={busy}>
              <IconRefresh size={14} className={busy ? 'animate-spin' : ''} />
              {busy ? '拉取中…' : '获取模型列表'}
            </Button>
            {draft.models.length > 0 && (
              <span className="text-[13px] text-muted tabular-nums">已获取 {draft.models.length} 个模型</span>
            )}
          </div>

          {draft.models.length > 0 ? (
            <Field label="默认对话模型">
              <Select
                value={draft.defaultModel}
                onChange={(event) => setDraft({ ...draft, defaultModel: event.target.value })}
              >
                {draft.models.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="默认对话模型（手动填写）" hint="如果该平台未开放 /models 接口，可直接填写模型 ID">
              <TextInput
                placeholder="例如 gpt-4o-mini / deepseek-chat"
                value={draft.defaultModel}
                onChange={(event) => setDraft({ ...draft, defaultModel: event.target.value })}
              />
            </Field>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-line pt-3.5">
            <Button onClick={() => setDraft(null)}>取消</Button>
            <Button variant="primary" onClick={() => void save()} disabled={busy}>
              保存配置
            </Button>
          </div>
        </Card>
      ) : providers.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface">
          <EmptyState
            icon={<IconCpu size={20} />}
            title="还没有配置模型平台"
            action={
              <Button
                variant="primary"
                onClick={() => {
                  setDraft({ ...blank })
                  setStatus(null)
                }}
              >
                <IconPlus size={15} />
                添加第一个平台
              </Button>
            }
          >
            配置 OpenAI 兼容、Anthropic 或 Gemini 平台后，即可在聊天和扩展打招呼语中使用 AI 能力。
          </EmptyState>
        </div>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {providers.map((provider) => (
            <li key={provider.id}>
              <div className="flex items-start justify-between gap-4 rounded-xl border border-line bg-surface px-4 py-3.5 transition-colors hover:border-line-strong">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[14px] font-semibold text-body">{provider.name || '未命名平台'}</span>
                    <Badge tone="accent">{provider.kind}</Badge>
                  </div>
                  <p className="truncate font-mono text-[12px] text-muted">{provider.baseUrl}</p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
                    <span>
                      默认模型：<span className="font-mono text-body2">{provider.defaultModel || '未选择'}</span>
                    </span>
                    <span className="tabular-nums">缓存 {provider.models?.length ?? 0} 个模型</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button size="sm" onClick={() => edit(provider)}>
                    <IconEdit size={13} />
                    编辑
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void remove(provider.id)}>
                    <IconTrash size={13} />
                    删除
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
