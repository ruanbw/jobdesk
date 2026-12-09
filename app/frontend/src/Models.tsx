import { useEffect, useMemo, useRef, useState } from 'react'

import { Catalog, DeleteProvider, FetchModels, Providers, SaveProvider } from '../bindings/jobdesk/dataservice'
import { Provider } from '../bindings/jobdesk/internal/store/models'
import {
  Badge,
  Button,
  Card,
  ConfirmButton,
  EmptyState,
  Field,
  Notice,
  PageHeader,
  SegmentedControl,
  TextInput,
} from './ui'
import SelectMenu, { type MenuOption } from './ui/SelectMenu'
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

const PROTOCOL_OPTIONS = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'gemini', label: 'Gemini' },
]

export default function Models() {
  const [providers, setProviders] = useState<Provider[]>([])
  const [presets, setPresets] = useState<Preset[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  // 异步回调里比对当前草稿身份用（获取模型列表期间编辑已变更时丢弃旧结果，见 fetchModels）
  const draftRef = useRef<Draft | null>(null)
  draftRef.current = draft
  const [showKey, setShowKey] = useState(false)
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = async () => {
    const [list, catalog] = await Promise.all([Providers(), Catalog()])
    setProviders(list ?? [])
    setPresets((catalog?.providers as Preset[]) ?? [])
  }

  useEffect(() => {
    void reload().catch(() => {})
  }, [])

  const presetOptions: MenuOption[] = useMemo(
    () => [
      { value: '', label: '自定义平台（手动填写 Base URL）', description: '任意 OpenAI / Anthropic / Gemini 兼容服务' },
      ...presets.map((preset) => ({
        value: preset.id,
        label: preset.name,
        badge: preset.kind,
        description: preset.baseUrl,
        searchText: `${preset.id} ${preset.name} ${preset.kind} ${preset.baseUrl}`,
      })),
    ],
    [presets],
  )

  const modelOptions: MenuOption[] = useMemo(
    () => (draft?.models ?? []).map((model) => ({ value: model, label: model })),
    [draft?.models],
  )

  const pickPreset = (presetId: string) => {
    if (!presetId) {
      setDraft((current) => ({ ...(current ?? blank), presetId: '' }))
      return
    }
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
    const fingerprint = `${draft.id}|${kind}|${baseUrl}|${apiKey}`
    setBusy(true)
    setStatus(null)
    try {
      const models = (await FetchModels(kind, baseUrl, apiKey)) ?? []
      // 请求期间改了端点/密钥或切去编辑另一提供商：旧结果不能并进新草稿（会把 A 的模型写给 B，保存后配置错配）
      const now = draftRef.current
      if (!now || `${now.id}|${now.kind}|${now.baseUrl}|${now.apiKey}` !== fingerprint) {
        setStatus({ text: '获取期间编辑内容已变更，结果已丢弃，请重新获取模型列表' })
        return
      }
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
        description="选择模型服务商，填入密钥即可使用。"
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

      {draft && (
        <Card className="gap-4 p-5">
          <div className="flex items-center justify-between pb-1">
            <h3 className="text-[15px] font-semibold text-body">{draft.id ? '编辑平台配置' : '新增模型平台'}</h3>
            <Button size="sm" variant="subtle" onClick={() => setDraft(null)}>
              返回列表
            </Button>
          </div>

          <Field label="从预设目录快速填充">
            <SelectMenu
              searchable
              searchPlaceholder="搜索平台名称、ID 或 Base URL…"
              placeholder="选择预设平台或自定义"
              value={draft.presetId}
              options={presetOptions}
              minMenuWidth={340}
              maxMenuWidth={560}
              onChange={pickPreset}
            />
          </Field>

          <Field label="接口协议">
            <SegmentedControl
              value={draft.kind}
              options={PROTOCOL_OPTIONS}
              onChange={(kind) => setDraft({ ...draft, kind })}
              className="w-full"
            />
          </Field>

          <Field label="显示名称">
            <TextInput
              placeholder="例如 OpenAI / DeepSeek"
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </Field>

          <Field label="Base URL">
            <TextInput
              placeholder="https://api.example.com/v1"
              value={draft.baseUrl}
              onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
            />
          </Field>

          <Field label="API Key" hint="本地 Ollama 或免密代理网关可留空">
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
                className="absolute right-2 flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-hover hover:text-body"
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
              <SelectMenu
                searchable={draft.models.length > 6}
                searchPlaceholder="搜索模型 ID…"
                placeholder="选择默认模型"
                value={draft.defaultModel}
                options={modelOptions}
                minMenuWidth={300}
                maxMenuWidth={560}
                onChange={(defaultModel) => setDraft({ ...draft, defaultModel })}
              />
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

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="subtle" onClick={() => setDraft(null)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={busy}>
              保存配置
            </Button>
          </div>
        </Card>
      )}

      {!draft && providers.length === 0 && (
        <div className="rounded-2xl bg-surface">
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
      )}

      {!draft && providers.length > 0 && (
        <ul className="flex flex-col gap-2.5">
          {providers.map((provider) => (
            <li key={provider.id}>
              <div className="flex items-start justify-between gap-4 rounded-2xl bg-surface px-4 py-3.5 transition-colors hover:bg-surface2/60">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[14px] font-semibold text-body">{provider.name || '未命名平台'}</span>
                    <Badge tone="accent">{provider.kind}</Badge>
                  </div>
                  <p className="truncate font-mono text-[12px] text-muted">{provider.baseUrl}</p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-muted">
                    <span>
                      默认模型：<span className="font-mono text-body2">{provider.defaultModel || '未选择'}</span>
                    </span>
                    <span className="tabular-nums">{provider.models?.length ?? 0} 个模型</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button size="sm" variant="subtle" onClick={() => edit(provider)}>
                    <IconEdit size={13} />
                    编辑
                  </Button>
                  <ConfirmButton
                    title="删除平台"
                    confirmLabel="确认删除"
                    disabled={busy}
                    onConfirm={() => void remove(provider.id)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                    confirmClassName="h-7 rounded-lg px-2.5 text-[12.5px]"
                  >
                    <IconTrash size={13} />
                    删除
                  </ConfirmButton>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
