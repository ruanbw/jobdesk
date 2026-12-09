import { detectSource, type JobSource } from './sources.ts';

/**
 * 沟通页适配器。
 *
 * 三站的聊天窗口结构完全不同，但需要的东西是一样的：
 * 一个可写输入框、同容器里的发送按钮、一段消息列表，以及顶部岗位栏。
 * 这里只放选择器与判别正则，DOM 操作仍留在 content script 里。
 */
export interface ChatAdapter {
  /** 可写输入框（contenteditable 或 textarea），供 querySelectorAll 使用 */
  editorSelector: string;
  /** 发送按钮所在的对话容器：输入框必须在同一容器内，避免写进搜索/备注框 */
  containerSelector: string;
  /** 直接命中的发送按钮选择器；文本「发送」与 class 兜底在脚本里 */
  sendButtonSelectors: string[];
  chatListSelectors: string[];
  messageItemSelectors: string[];
  /** 好友列表 / 会话列表，误判会把这些当成消息 */
  sidebarListRe: RegExp;
  systemClassRe: RegExp;
  selfClassRe: RegExp;
  hrClassRe: RegExp;
  jobHeader: {
    /** 沟通页顶部岗位栏容器 */
    container: string[];
    linkSelector: string;
    title: string[];
    salary: string[];
    company: string[];
  };
}

const BOSS: ChatAdapter = {
  editorSelector: '[contenteditable="true"], textarea',
  containerSelector: '[class*="chat"], [class*="dialog"], [class*="window"], [class*="conversation"]',
  sendButtonSelectors: ['[class*="send"]', 'button[class*="send"]'],
  chatListSelectors: [
    '.chat-message ul.im-list',
    '.chat-message .im-list',
    '.chat-record .im-list',
    '.message-list',
    '.chat-message',
    '.chat-record',
    '[class*="message-list"]',
    '[class*="chat-message"]',
    '[class*="chat-record"]',
    '[class*="msg-list"]',
  ],
  messageItemSelectors: [
    'li.message-item',
    '.message-item',
    '[class*="item-myself"], [class*="item-friend"]',
    '[class*="msg-item"]',
    '[class*="message-item"]',
    '[class*="chat-item"]',
  ],
  sidebarListRe: /friend-list|user-list|contact-list|chat-user|geek-list|conversation-list/i,
  systemClassRe:
    /(?:^|[-_\s])(item-system|system|msg-time|message-time|time-tip|chat-time|history-tip|divider|notice|recall)(?:$|[-_\s])/i,
  selfClassRe:
    /(?:^|[-_\s])(item-myself|myself|is-self|msg-self|msg-me|self-msg|chat-myself|mine|sender-me|msg-right)(?:$|[-_\s])/i,
  hrClassRe:
    /(?:^|[-_\s])(item-friend|friend|item-boss|item-hr|other|msg-other|msg-left|receive)(?:$|[-_\s])/i,
  jobHeader: {
    container: [
      '.position-content',
      '.chat-position-content',
      '[class*="position-main"]',
      '[class*="chat-header"]',
      '.base-info',
    ],
    linkSelector: 'a[href*="/job_detail/"]',
    title: ['.position-name', '[class*="position-name"]', '[class*="job-name"]', '[class*="job-title"]'],
    salary: ['.salary', '[class*="salary"]'],
    company: ['.company-name', '[class*="company"]'],
  },
};

// 猎聘的聊天窗是 Ant Design 弹层（.ant-im-modal / .im-ui-chat-container），
// 输入区与发送按钮都在 im- 前缀的 class 下。
const LIEPIN: ChatAdapter = {
  editorSelector: '[contenteditable="true"], textarea, .im-editor [contenteditable]',
  containerSelector:
    '.ant-im-modal, [class*="im-ui-chat"], [class*="im-chat"], [class*="im-"], [class*="chat"], [class*="dialog"]',
  sendButtonSelectors: [
    '[class*="im-send"]',
    '[class*="send-btn"]',
    '[class*="sendBtn"]',
    '[class*="btn-send"]',
    'button[class*="send"]',
  ],
  chatListSelectors: [
    '.im-message-list',
    '.message-list',
    '.chat-content .message-list',
    '[class*="im-message"]',
    '[class*="chat-message"]',
    '[class*="msg-list"]',
    '[class*="message-list"]',
    '.chat-record',
  ],
  messageItemSelectors: [
    '.im-message-item',
    '[class*="im-message-item"]',
    '[class*="message-item"]',
    '[class*="msg-item"]',
    '[class*="chat-item"]',
    '[class*="im-item"]',
  ],
  sidebarListRe: /friend-list|user-list|contact-list|session-list|conversation-list|chat-user|geek-list/i,
  systemClassRe:
    /(?:^|[-_\s])(item-system|system|msg-time|message-time|time-tip|chat-time|history-tip|divider|notice|recall|tip)(?:$|[-_\s])/i,
  selfClassRe:
    /(?:^|[-_\s])(item-myself|myself|is-self|msg-self|msg-me|self-msg|chat-myself|mine|sender-me|msg-right|message-mine|im-mine|right)(?:$|[-_\s])/i,
  hrClassRe:
    /(?:^|[-_\s])(item-friend|friend|item-other|other|msg-other|msg-left|receive|message-other|im-other|left)(?:$|[-_\s])/i,
  jobHeader: {
    container: [
      '[class*="job-info"]',
      '[class*="position"]',
      '[class*="chat-header"]',
      '[class*="chat-top"]',
      '[class*="im-header"]',
    ],
    // 收窄到岗位路径：宽泛的 .shtml 会把同栏的公司页链接（/company/*.shtml）当成岗位链接
    linkSelector: 'a[href*="/job/"], a[href*="/a/"]',
    title: ['.job-title', '[class*="job-title"]', '[class*="job-name"]', '[class*="position-name"]'],
    salary: ['.job-salary', '[class*="salary"]'],
    company: ['.company-name', '[class*="company-name"]', '[class*="company"]'],
  },
};

// 智联的消息中心不在主站，而在 i.zhaopin.com/im/；选择器取自线上 IM 页实测：
// 输入框 textarea.im-sender__input、发送按钮 button.im-sender__send-btn、
// 时间线 .im-main-panel__timeline、对方气泡 .im-message__bubble（我方带 --me）。
const ZHILIAN: ChatAdapter = {
  editorSelector: 'textarea.im-sender__input, [contenteditable="true"], textarea',
  containerSelector:
    '[class*="im-main-panel"], [class*="im-chat"], [class*="im-"], [class*="chat"], [class*="dialog"]',
  sendButtonSelectors: [
    'button.im-sender__send-btn',
    'button.im-sender__send',
    '[class*="send-btn"]',
    '[class*="btn-send"]',
    'button[class*="send"]',
  ],
  chatListSelectors: [
    '.im-main-panel__timeline',
    '[class*="im-main-panel__timeline"]',
    '[class*="message-list"]',
    '[class*="im-message"]',
    '[class*="chat-list"]',
    '[class*="msg-list"]',
  ],
  messageItemSelectors: [
    '.im-message__bubble',
    '[class*="im-message__bubble"]',
    '[class*="message-item"]',
    '[class*="msg-item"]',
    '[class*="chat-item"]',
  ],
  sidebarListRe: /friend-list|user-list|contact-list|session-list|conversation-list|chat-user|geek-list|dialog-list/i,
  systemClassRe:
    /(?:^|[-_\s])(item-system|system|msg-time|message-time|time-tip|chat-time|history-tip|divider|notice|recall|tip)(?:$|[-_\s])/i,
  selfClassRe:
    /im-message__bubble--me|(?:^|[-_\s])(item-myself|myself|is-self|msg-self|msg-me|self-msg|chat-myself|mine|sender-me|msg-right|message-right)(?:$|[-_\s])/i,
  hrClassRe:
    /(?:^|[-_\s])(item-friend|friend|item-other|other|msg-other|msg-left|receive|message-left)(?:$|[-_\s])/i,
  jobHeader: {
    container: [
      '[class*="im-chat-header"]',
      '[class*="im-main-panel__header"]',
      '[class*="job-info"]',
      '[class*="position"]',
      '[class*="chat-header"]',
    ],
    // 只认 /jobdetail/：宽泛的 .htm 会把公司页（/companydetail/*.htm）选成岗位链接
    linkSelector: 'a[href*="/jobdetail/"]',
    title: ['.im-chat-header__job-title', '.im-chat-header__job-main', '[class*="job-title"]', '[class*="job-name"]'],
    salary: ['.salary', '[class*="salary"]'],
    company: ['.company-name', '[class*="company-name"]', '[class*="company"]'],
  },
};

const ADAPTERS: Record<JobSource, ChatAdapter> = {
  boss: BOSS,
  liepin: LIEPIN,
  zhilian: ZHILIAN,
};

export function chatAdapter(url?: string): ChatAdapter {
  return ADAPTERS[detectSource(url ?? '') ?? 'boss'];
}
