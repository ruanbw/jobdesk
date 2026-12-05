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
  off: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
}

/** 模型 + 推理强度合成一个控件：左边选模型，右边选推理档位 */
export default function ModelPicker({ models, modelKey, levels, thinking, disabled, onModel, onThinking }: Props) {
  const options = levels.length ? levels : ['off']
  const thinkingDisabled = disabled || options.length <= 1

  return (
    <div className="picker">
      <select
        className="picker__model"
        value={modelKey}
        disabled={disabled}
        onChange={(event) => onModel(event.target.value)}
        title="切换模型"
      >
        {!models.length && <option value="">（无可选模型）</option>}
        {models.map((model) => {
          const key = `${model.provider}/${model.id}`
          return (
            <option key={key} value={key}>
              {model.id}
            </option>
          )
        })}
      </select>

      <span className="picker__sep" aria-hidden="true" />

      <select
        className="picker__level"
        value={thinking}
        disabled={thinkingDisabled}
        onChange={(event) => onThinking(event.target.value)}
        title={thinkingDisabled ? '当前模型不支持推理档位' : '推理强度'}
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
