import type { ModelOption } from '../bindings/bossapp/internal/chat/models'

interface Props {
  models: ModelOption[]
  modelKey: string
  levels: string[]
  thinking: string
  disabled?: boolean
  onModel: (key: string) => void
  onThinking: (level: string) => void
}

const LEVEL_LABEL: Record<string, string> = {
  off: '关闭推理',
  minimal: '推理 · 最低',
  low: '推理 · 低',
  medium: '推理 · 中',
  high: '推理 · 高',
  xhigh: '推理 · 很高',
  max: '推理 · 最高',
}

const selectClass =
  'h-7 cursor-pointer rounded-md border-0 bg-transparent px-2 py-0 text-[13px] text-body hover:bg-surface2 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent'

/** 模型 + 推理强度合成一个紧凑控件 */
export default function ModelPicker({ models, modelKey, levels, thinking, disabled, onModel, onThinking }: Props) {
  const options = levels.length ? levels : ['off']
  const thinkingDisabled = disabled || options.length <= 1

  return (
    <div className="inline-flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5">
      <select
        className={`${selectClass} max-w-[280px]`}
        value={modelKey}
        disabled={disabled}
        onChange={(event) => onModel(event.target.value)}
        title="切换对话模型"
      >
        {!models.length && <option value="">（未配置模型）</option>}
        {models.map((model) => {
          const key = `${model.provider}/${model.id}`
          return (
            <option key={key} value={key}>
              {model.id}
            </option>
          )
        })}
      </select>

      <span aria-hidden="true" className="h-3.5 w-px bg-line-strong" />

      <select
        className={selectClass}
        value={thinking}
        disabled={thinkingDisabled}
        onChange={(event) => onThinking(event.target.value)}
        title={thinkingDisabled ? '当前模型不支持推理强度调节' : '推理强度'}
      >
        {options.map((level) => (
          <option key={level} value={level}>
            {LEVEL_LABEL[level] ?? level}
          </option>
        ))}
      </select>
    </div>
  )
}
