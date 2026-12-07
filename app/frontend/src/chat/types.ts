/**
 * 聊天模块的公共类型。页面（Chat.tsx）与嵌入面板（ResumePage 设计页）
 * 共用同一套类型，避免两处各自定义一份。
 */

export interface PendingJobChat {
  jobId: string
  jobTitle: string
  mode: 'analyze' | 'interview'
  nonce: number
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  streaming?: boolean
}

export interface ToolActivity {
  id: string
  name: string
  label: string
  detail?: string
  status: 'running' | 'done' | 'error'
}

/** 设计工作区绑定：前端把当前草稿同步给 Agent 工具，并接收 Agent 的改动。 */
export interface DesignContext {
  resumeId?: number | null
  resumeName?: string
  templateId?: string
  templateTitle?: string
  /** 当前生效的样式（草稿优先，其次已保存样式） */
  style: unknown
  /** 草稿是否与已保存版本不同 */
  dirty: boolean
}
