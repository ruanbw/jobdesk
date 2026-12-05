import { useEffect, useMemo, useState } from 'react'

import { Catalog, DeleteProvider, FetchModels, Providers, SaveProvider } from '../bindings/bossapp/dataservice'
import { Provider } from '../bindings/bossapp/internal/store/models'
import { Button, Card, Field, Notice, Select, TextInput } from './ui'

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
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = async () => {
    const [list, catalog] = await Promise.all([Providers(), Catalog()])
    setProviders(list ?? [])
    setPresets((catalog?.providers as Preset[]) ?? [])
    setSyncedAt((catalog?.syncedAt as string) ?? '')
  }

  useEffect(() => {
    void reload()
  }, [])

  const matched = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return presets.slice(0, 40)
    return presets
      .filter(
        (preset) =>
          preset.name.toLowerCase().includes(needle) ||
          preset.id.includes(needle) ||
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
    setStatus(null)
  }

  const fetchModels = async () => {
    if (!draft) return
    setBusy(true)
    setStatus(null)
    try {
      const models = await FetchModels(draft.kind, draft.baseUrl, draft.apiKey)
      setDraft({ ...draft, models, defaultModel: draft.defaultModel || models[0] || '' })
      setStatus({ text: `拉到 ${models.length} 个模型` })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!draft) return
    if (!draft.baseUrl.trim()) {
      setStatus({ text: 'base URL 不能为空', error: true })
      return
    }
    setBusy(true)
    try {
      await SaveProvider(new Provider(draft))
      await reload()
      setDraft(null)
      setStatus({ text: '已保存' })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    if (!confirm('删除这个平台配置？')) return
    await DeleteProvider(id)
    await reload()
  }

  return (
    <div className="flex flex-col gap-4 overflow-y-auto px-6 pb-8 pt-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="mb-1 text-lg font-semibold">模型提供商</h2>
          <p className="text-[13px] text-muted">
            平台目录来自 models.dev 快照（{syncedAt || '未同步'}，{presets.length} 个），密钥按你的选择明文存在本机数据库。
          </p>
        </div>
        <Button
          variant="primary"
          onClick={() => {
            setDraft({ ...blank })
            setStatus(null)
          }}
        >
          + 添加平台
        </Button>
      </div>

      {status && <Notice kind={status.error ? 'error' : 'ok'}>{status.text}</Notice>}

      {draft ? (
        <Card>
          <Field label={`从目录选平台（${matched.length}）`}>
            <TextInput
              placeholder="搜名字 / id / base URL"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Select value={draft.presetId} onChange={(event) => pickPreset(event.target.value)}>
              <option value="">— 自定义（自己填 base URL）—</option>
              {matched.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name} · {preset.kind} · {preset.baseUrl}
                </option>
              ))}
            </Select>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="显示名称">
              <TextInput value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </Field>
            <Field label="协议">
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

          <Field label="API Key" hint="本地网关可留空">
            <TextInput
              type="password"
              placeholder="sk-..."
              value={draft.apiKey}
              onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
            />
          </Field>

          <div className="flex items-center gap-2.5">
            <Button onClick={() => void fetchModels()} disabled={busy}>
              {busy ? '请求中…' : '获取模型列表'}
            </Button>
            {draft.models.length > 0 && (
              <span className="text-xs text-muted">已拉到 {draft.models.length} 个模型</span>
            )}
          </div>

          {draft.models.length > 0 && (
            <Field label="默认模型">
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
          )}

          <div className="flex items-center gap-2.5">
            <Button variant="primary" onClick={() => void save()} disabled={busy}>
              保存
            </Button>
            <Button onClick={() => setDraft(null)}>取消</Button>
          </div>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {providers.length === 0 && <li className="text-[13px] text-muted">还没有配置平台。</li>}
          {providers.map((provider) => (
            <li key={provider.id}>
              <Card className="flex-row items-start justify-between">
              <div>
                <p className="text-sm font-semibold">
                  {provider.name} <span className="ml-1.5 rounded bg-accent-soft px-1.5 py-px text-[11px] font-medium text-accent">{provider.kind}</span>
                </p>
                <p className="text-[13px] text-muted">{provider.baseUrl}</p>
                <p className="text-[13px] text-muted">
                  默认模型 {provider.defaultModel || '未选择'} · 缓存 {provider.models?.length ?? 0} 个模型
                </p>
              </div>
                <div className="flex gap-2">
                  <Button onClick={() => edit(provider)}>编辑</Button>
                  <Button variant="danger" onClick={() => void remove(provider.id)}>
                    删除
                  </Button>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
