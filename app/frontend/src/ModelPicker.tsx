import { useMemo } from 'react'

import type { ModelOption } from '../bindings/jobdesk/internal/chat/models'
import { cn } from './ui'
import SelectMenu, { type MenuOption } from './ui/SelectMenu'
import { IconArrowRight, IconBrain, IconCpu } from './ui/icons'

interface Props {
  models: ModelOption[]
  modelKey: string
  levels: string[]
  thinking: string
  providerLabel?: string
  disabled?: boolean
  onModel: (key: string) => void
  onThinking: (level: string) => void
  onOpenSettings?: () => void
  /** 受控展开模型菜单（/model 命令使用） */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** 紧凑模式：输入框工具条里限制宽度 */
  dense?: boolean
}

const LEVEL_META: Record<string, { label: string; short: string; desc: string }> = {
  off: { label: '关闭推理', short: '关闭推理', desc: '直接作答，响应最快' },
  minimal: { label: '最低', short: '推理 · 最低', desc: '轻量思考' },
  low: { label: '低', short: '推理 · 低', desc: '适合常规分析' },
  medium: { label: '中', short: '推理 · 中', desc: '平衡深度与速度' },
  high: { label: '高', short: '推理 · 高', desc: '深度拆解复杂问题' },
  xhigh: { label: '很高', short: '推理 · 很高', desc: '更充分的推理预算' },
  max: { label: '最高', short: '推理 · 最高', desc: '最大推理深度' },
}

export default function ModelPicker({
  models,
  modelKey,
  levels,
  thinking,
  providerLabel,
  disabled,
  onModel,
  onThinking,
  onOpenSettings,
  open,
  onOpenChange,
  dense = false,
}: Props) {
  const modelOptions: MenuOption[] = useMemo(
    () =>
      models.map((model) => ({
        value: `${model.provider}/${model.id}`,
        label: model.id,
        group: model.provider === 'jobdesk' && providerLabel ? providerLabel : model.provider || '默认平台',
        searchText: `${providerLabel ?? ''} ${model.provider} ${model.id}`,
      })),
    [models, providerLabel],
  )

  const thinkingLevels = levels.length ? levels : ['off']
  const supportsThinking = thinkingLevels.length > 1
  const thinkingActive = Boolean(thinking && thinking !== 'off')

  const thinkingOptions: MenuOption[] = useMemo(
    () =>
      thinkingLevels.map((level) => ({
        value: level,
        label: LEVEL_META[level]?.label ?? level,
        description: LEVEL_META[level]?.desc,
      })),
    [thinkingLevels],
  )

  const modelMenuFooter = onOpenSettings ? (
    <button
      type="button"
      onClick={onOpenSettings}
      className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[12.5px] font-medium text-accent transition-colors hover:bg-accent-soft"
    >
      <span>{models.length ? '管理模型提供商' : '前往配置模型提供商'}</span>
      <IconArrowRight size={13} />
    </button>
  ) : null

  return (
    <div className="inline-flex items-center gap-1">
      <SelectMenu
        variant="ghost"
        value={modelKey}
        options={modelOptions}
        searchable={models.length > 6}
        searchPlaceholder="搜索模型…"
        placeholder={models.length ? '选择模型' : '未配置模型'}
        emptyText="暂未配置可用模型，请先添加模型提供商"
        disabled={disabled && models.length > 0}
        leadingIcon={<IconCpu size={14} className={modelKey ? 'text-accent' : 'text-muted'} />}
        title="切换对话模型"
        className={cn(dense ? 'max-w-[150px]' : 'max-w-[260px]')}
        minMenuWidth={240}
        maxMenuWidth={320}
        footer={modelMenuFooter}
        open={open}
        onOpenChange={onOpenChange}
        onChange={onModel}
      />

      {supportsThinking && (
        <SelectMenu
          variant="ghost"
          value={thinking || 'off'}
          options={thinkingOptions}
          disabled={disabled}
          leadingIcon={<IconBrain size={14} className={thinkingActive ? 'text-accent' : 'text-muted'} />}
          title="调节推理强度"
          minMenuWidth={210}
          maxMenuWidth={240}
          className={cn(thinkingActive && 'bg-accent-soft/80 text-accent hover:bg-accent-soft')}
          onChange={onThinking}
        />
      )}
    </div>
  )
}
