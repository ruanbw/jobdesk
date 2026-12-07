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

/** 从岗位列表/详情页点「@ 提问」：新建岗位会话并把岗位放进输入框。 */
export interface PendingJobMention {
  jobId: string
  jobTitle: string
  company?: string
  nonce: number
}

/** 输入框里 @ 引用的岗位（发送时后端按 ID 取最新 JD）。 */
export interface JobRef {
  id: string
  title: string
  company?: string
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  streaming?: boolean
  /** 用户消息随附的图片（历史来自 pi 会话，发送时来自本地附件） */
  images?: ChatImage[]
  /** 本条消息 @ 引用的岗位（用于气泡展示） */
  mentions?: JobRef[]
}

export interface ChatImage {
  mimeType: string
  /** base64，不含 data: 前缀 */
  data: string
}

/** Composer 里待发送的附件（前端本地态）。 */
export interface Attachment {
  id: string
  name: string
  mimeType: string
  /** base64，不含 data: 前缀 */
  data: string
  size: number
  /** 图片的 data URL，用于缩略图预览 */
  preview?: string
}

/** 斜杠命令：应用内置动作 + pi 的 prompt 模板 / skill / 扩展命令。 */
export interface SlashCommand {
  name: string
  description?: string
  source: 'builtin' | 'prompt' | 'skill' | 'extension'
  group?: string
}

/** 模型请求失败后的自动重试状态（来自 pi 的 auto_retry_start / auto_retry_end 事件）。 */
export interface RetryState {
  attempt: number
  maxAttempts: number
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
