import { useEffect, useMemo, useState } from 'react'

import { Catalog, DeleteProvider, FetchModels, Providers, SaveProvider } from '../bindings/bossapp/dataservice'
import { Provider } from '../bindings/bossapp/internal/store/models'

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
    <div className="models">
      <div className="models__head">
        <div>
          <h2>模型提供商</h2>
          <p className="hint">
            平台目录来自 models.dev 快照（{syncedAt || '未同步'}，{presets.length} 个），密钥按你的选择明文存在本机数据库。
          </p>
        </div>
        <button className="primary" onClick={() => { setDraft({ ...blank }); setStatus(null) }}>
          + 添加平台
        </button>
      </div>

      {status && <p className={status.error ? 'notice' : 'ok'}>{status.text}</p>}

      {draft ? (
        <section className="editor">
          <label className="field">
            <span>从目录选平台（{matched.length}）</span>
            <input placeholder="搜名字 / id / base URL" value={search} onChange={(event) => setSearch(event.target.value)} />
            <select value={draft.presetId} onChange={(event) => pickPreset(event.target.value)}>
              <option value="">— 自定义（自己填 base URL）—</option>
              {matched.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name} · {preset.kind} · {preset.baseUrl}
                </option>
              ))}
            </select>
          </label>

          <div className="grid2">
            <label className="field">
              <span>显示名称</span>
              <input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </label>
            <label className="field">
              <span>协议</span>
              <select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value })}>
                <option value="openai">OpenAI 兼容</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Gemini</option>
              </select>
            </label>
          </div>

          <label className="field">
            <span>Base URL</span>
            <input
              placeholder="https://api.example.com/v1"
              value={draft.baseUrl}
              onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
            />
          </label>

          <label className="field">
            <span>API Key</span>
            <input
              type="password"
              placeholder="sk-..."
              value={draft.apiKey}
              onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
            />
          </label>

          <div className="actions">
            <button className="ghost" onClick={() => void fetchModels()} disabled={busy}>
              {busy ? '请求中…' : '获取模型列表'}
            </button>
            {draft.models.length > 0 && <span className="hint">已拉到 {draft.models.length} 个模型</span>}
          </div>

          {draft.models.length > 0 && (
            <label className="field">
              <span>默认模型</span>
              <select
                value={draft.defaultModel}
                onChange={(event) => setDraft({ ...draft, defaultModel: event.target.value })}
              >
                {draft.models.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="actions">
            <button className="primary" onClick={() => void save()} disabled={busy}>
              保存
            </button>
            <button className="ghost" onClick={() => setDraft(null)}>
              取消
            </button>
          </div>
        </section>
      ) : (
        <ul className="providers">
          {providers.length === 0 && <li className="empty">还没有配置平台。</li>}
          {providers.map((provider) => (
            <li key={provider.id} className="provider">
              <div>
                <p className="provider__name">
                  {provider.name} <span className="provider__kind">{provider.kind}</span>
                </p>
                <p className="hint">{provider.baseUrl}</p>
                <p className="hint">
                  默认模型 {provider.defaultModel || '未选择'} · 缓存 {provider.models?.length ?? 0} 个模型
                </p>
              </div>
              <div className="provider__actions">
                <button className="ghost" onClick={() => edit(provider)}>
                  编辑
                </button>
                <button className="danger" onClick={() => void remove(provider.id)}>
                  删除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
