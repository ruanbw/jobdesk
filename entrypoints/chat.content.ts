import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import type { ChatTurn, ReplyResult, ReplyScenario } from '@/lib/api.ts';
import { chatAdapter } from '@/lib/jobdesk/chat-adapter.ts';
import { extractJobInfo } from '@/lib/jobdesk/extract.ts';
import type { JobInfo } from '@/lib/jobdesk/messages.ts';
import { isJobDetailUrl, jobId as jobIdOf } from '@/lib/jobdesk/sources.ts';

const ACTIONS_ID = 'jobdesk-chat-actions';
const BUTTON_ID = 'jobdesk-greeting-button';
const REPLY_BUTTON_ID = 'jobdesk-reply-button';
const POPOVER_ID = 'jobdesk-reply-popover';

const SCENARIOS: { key: ReplyScenario; label: string }[] = [
  { key: 'auto', label: '智能续聊' },
  { key: 'salary', label: '谈薪资' },
  { key: 'leaving', label: '离职原因' },
  { key: 'interview', label: '约面试' },
  { key: 'followup', label: '跟进破冰' },
];

export default defineContentScript({
  // 三站的沟通页：BOSS / 猎聘 / 智联 全站注入，由脚本自己判断是否在对话窗口里
  matches: ['*://*.zhipin.com/*', '*://*.liepin.com/*', '*://*.zhaopin.com/*'],
  runAt: 'document_idle',
  main() {
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      const payload = message as { type?: string; text?: string; jobId?: string } | undefined;
      if (payload?.type !== 'INSERT_TEXT' || !payload.text) return;
      // 调用方声明的预期岗位与本页当前会话不一致时不填：侧边栏点击瞬间切标签页可能把 A 文案填进 B 输入框。
      // 两边都取到 ID 才比对，取不到（顶部岗位栏缺失）时放行，交给侧边栏的标签页复核兜底。
      if (payload.jobId) {
        const currentId = jobIdOf(currentJob().url);
        if (currentId && currentId !== payload.jobId) {
          sendResponse({ ok: false, reason: 'job-mismatch' });
          return;
        }
      }
      sendResponse({ ok: insertText(payload.text) });
    });

    // 页面是 SPA，沟通窗口随时开关：防抖监听 DOM 变化 + 低频兜底检查，避免高频布局重排
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleEnsure = () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => ensureButton(), 300);
    };

    let timer: ReturnType<typeof setInterval> | undefined;
    let observer: MutationObserver | null = null;
    const startWatching = () => {
      clearInterval(timer);
      timer = setInterval(ensureButton, 2500);
      observer?.disconnect();
      observer = new MutationObserver(scheduleEnsure);
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
      ensureButton();
    };
    const disposeWatching = () => {
      clearTimeout(debounceTimer);
      clearInterval(timer);
      observer?.disconnect();
      observer = null;
      closeReplyPopover();
    };

    startWatching();
    window.addEventListener('pagehide', disposeWatching);
    // bfcache 恢复：文档未重建但定时器/观察者已在 pagehide 时停掉，pageshow 时重新拉起（一次性销毁会让恢复后按钮全灭）
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) startWatching();
    });
  },
});

function isVisible(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function currentChatAdapter() {
  return chatAdapter(location.href);
}

function findSendButton(): HTMLElement | null {
  const adapter = currentChatAdapter();
  const direct: HTMLElement[] = [];
  for (const selector of adapter.sendButtonSelectors) {
    const el = document.querySelector<HTMLElement>(selector);
    if (el && isVisible(el)) direct.push(el);
  }
  if (direct.length) return direct[0] ?? null;

  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>('button, [role="button"], [class*="send"]'),
  ).filter(isVisible);

  return (
    candidates.find((el) => /发送/.test(el.textContent ?? '')) ??
    candidates.find((el) => /send/i.test(el.className)) ??
    null
  );
}

function findEditor(): HTMLElement | null {
  const adapter = currentChatAdapter();
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(adapter.editorSelector),
  ).filter(isVisible);
  if (!candidates.length) return null;

  // 输入框必须与发送按钮在同一个对话区。脚本匹配整站，原先用「全文档最后一个
  // 可见输入框」兜底会把回复写进反馈/备注/搜索框，而 insertText 仍返回成功。
  const send = findSendButton();
  if (!send) return null;

  // 从发送按钮逐级向上，取最近的、同时包含可用输入框的祖先。
  // 不能用 class 容器匹配：`[class*="im-"]` 这类规则会命中发送按钮自身
  // （如 .im-sender__send-btn），容器就成了按钮，输入框永远找不到。
  let node = send.parentElement;
  while (node && node !== document.body) {
    const editor = candidates.find((el) => node!.contains(el));
    if (editor) return editor;
    node = node.parentElement;
  }

  // 兜底：按站点容器选择器再匹配一次
  const container = send.parentElement?.closest<HTMLElement>(adapter.containerSelector) ?? null;
  if (!container) return null;
  return candidates.find((el) => container.contains(el)) ?? null;
}

/** 写入输入框：contenteditable 用 execCommand 才会触发框架的 input 事件 */
function insertText(text: string): boolean {
  const editor = findEditor();
  if (!editor) return false;

  editor.focus();

  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const proto = editor instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(editor, text);
    else editor.value = text;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  try {
    if (document.execCommand('insertText', false, text)) return true;
  } catch {
    // execCommand 在部分富文本编辑器里会抛错；下面走 textContent 兜底
  }

  editor.textContent = text;
  editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
  return true;
}


const PURE_TIME_RE =
  /^(?:昨天|前天|今天|星期[一二三四五六日天]|周[一二三四五六日天]|\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?|\d{1,2}[-/月]\d{1,2}日?)?\s*\d{1,2}:\d{2}(?::\d{2})?$/;
const SYSTEM_TEXT_RE =
  /^(?:已读|未读|送达|对方已读|对方正在输入\.{0,3}|撤回了一条消息|你撤回了一条消息|对方撤回了一条消息|以上是历史消息|正在与您沟通该职位|正在沟通该职位|简历已发送|已发送简历|已同意|已拒绝|交换微信|交换电话|求简历|发简历)$/;

function cleanMessageText(raw: string): string {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function findChatScope(): ParentNode {
  const adapter = currentChatAdapter();
  const editor = findEditor();
  const chatRoot = editor?.closest<HTMLElement>(adapter.containerSelector) ?? document;

  for (const root of chatRoot === document ? [document] : [chatRoot, document]) {
    for (const selector of adapter.chatListSelectors) {
      const lists = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
        (el) => isVisible(el) && !adapter.sidebarListRe.test(el.className),
      );
      if (!lists.length) continue;
      const withMessages = lists.find((list) =>
        list.querySelector(
          '[class*="item-myself"], [class*="item-friend"], .message-item, [class*="msg-item"], [class*="message-item"]',
        ),
      );
      if (withMessages) return withMessages;
      const last = lists[lists.length - 1];
      if (last) return last;
    }
  }
  return chatRoot;
}

function collectMessageItems(scope: ParentNode): HTMLElement[] {
  const adapter = currentChatAdapter();
  for (const selector of adapter.messageItemSelectors) {
    const raw = Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter((el) => {
      if (!isVisible(el)) return false;
      if (typeof el.className === 'string' && adapter.sidebarListRe.test(el.className)) return false;
      return true;
    });
    if (!raw.length) continue;

    const deduped = raw.filter((el) => !raw.some((other) => other !== el && el.contains(other)));
    if (deduped.length) return deduped;
  }
  return [];
}

function elementClassChain(el: HTMLElement): string {
  const parts: string[] = [];
  if (typeof el.className === 'string') parts.push(el.className);
  const firstChild = el.firstElementChild as HTMLElement | null;
  if (firstChild && typeof firstChild.className === 'string') parts.push(firstChild.className);
  const parent = el.parentElement;
  if (parent && typeof parent.className === 'string' && /item-|msg-|message-/.test(parent.className)) {
    parts.push(parent.className);
  }
  return parts.join(' ');
}

function detectTurnRole(item: HTMLElement, scopeRect: DOMRect | null): 'hr' | 'me' {
  const adapter = currentChatAdapter();
  const classes = elementClassChain(item);
  if (adapter.selfClassRe.test(classes)) return 'me';
  if (adapter.hrClassRe.test(classes)) return 'hr';

  if (item.closest('[class*="item-myself"], [class*="myself"], [class*="msg-self"], [class*="message-mine"]')) {
    return 'me';
  }
  if (item.closest('[class*="item-friend"], [class*="item-boss"], [class*="item-hr"], [class*="message-other"]')) {
    return 'hr';
  }

  if (scopeRect && scopeRect.width > 160) {
    const bubble =
      item.querySelector<HTMLElement>('.text, [class*="text-content"], [class*="bubble"], [class*="msg-content"], p') ??
      item;
    const rect = bubble.getBoundingClientRect();
    if (rect.width > 0 && rect.width < scopeRect.width * 0.8) {
      const bubbleCenter = rect.left + rect.width / 2;
      const scopeCenter = scopeRect.left + scopeRect.width / 2;
      if (bubbleCenter > scopeCenter + 24) return 'me';
    }
  }
  return 'hr';
}

function extractTurnText(item: HTMLElement): string {
  if (typeof item.className === 'string' && currentChatAdapter().systemClassRe.test(item.className)) return '';

  const textTarget =
    item.querySelector<HTMLElement>(
      '.text, .msg-text, .text-content, [class*="text-content"], [class*="msg-text"], [class*="bubble-text"], [class*="message-text"], p',
    ) ?? item;

  const clone = textTarget.cloneNode(true) as HTMLElement;
  for (const node of clone.querySelectorAll(
    '[class*="status"], [class*="read"], [class*="time"], [class*="avatar"], [class*="figure"], button, svg, style, script',
  )) {
    node.remove();
  }

  const text = cleanMessageText(clone.textContent ?? '');
  if (!text || PURE_TIME_RE.test(text) || SYSTEM_TEXT_RE.test(text)) return '';
  return text;
}

export function extractChatMessages(limit = 16): ChatTurn[] {
  const scope = findChatScope();
  const items = collectMessageItems(scope);
  if (!items.length) return [];

  const scopeRect = scope instanceof HTMLElement ? scope.getBoundingClientRect() : null;
  const turns: ChatTurn[] = [];

  for (const item of items) {
    const text = extractTurnText(item);
    if (!text) continue;
    const role = detectTurnRole(item, scopeRect);
    turns.push({ role, text });
  }

  return turns.slice(-Math.max(1, limit));
}


// 模型状态缓存 60 秒，避免每次挂按钮都问 app
let modelReady: boolean | null = null;
// 区分「桌面端没启动」与「未配置模型」：background 在 providers 请求失败时回 offline:true
let modelOffline = false;
let checkedAt = 0;

async function checkModelReady(force = false): Promise<boolean> {
  if (!force && modelReady !== null && Date.now() - checkedAt < 60_000) return modelReady;

  try {
    const result = (await browser.runtime.sendMessage({ type: 'MODEL_STATUS' })) as
      | { ready?: boolean; offline?: boolean }
      | undefined;
    modelReady = Boolean(result?.ready);
    modelOffline = Boolean(result?.offline);
  } catch {
    modelReady = false;
    modelOffline = true;
  }
  checkedAt = Date.now();
  return modelReady;
}

/** 当前会话指纹：岗位 URL + 标题。生成期间切会话时用它校验，防止把 A 的文案填进 B。 */
function jobFingerprint(job?: JobInfo): string {
  const current = job ?? currentJob();
  return `${current.url}\n${current.title}`;
}

function currentJob(): JobInfo {
  const adapter = currentChatAdapter();
  const job = extractJobInfo();
  if (isJobDetailUrl(location.href) && (job.title || job.description)) return job;

  // 沟通页顶部岗位栏：提取真实岗位链接（供后端按 ID 补全 JD）、职位名、薪资与公司
  const header = adapter.jobHeader.container
    .map((selector) => document.querySelector<HTMLElement>(selector))
    .find((el): el is HTMLElement => Boolean(el));
  if (!header) {
    // 找不到岗位栏容器时不要用整页首匹配（会命中推荐栏岗位冒充当前岗位）：
    // 字段留空、URL 用当前页，等待后端按当前会话补全。
    return {
      ...job,
      title: isJobDetailUrl(location.href) ? job.title : '',
      salary: '',
      company: '',
      url: job.url,
    };
  }

  const jobLink = header.querySelector<HTMLAnchorElement>(adapter.jobHeader.linkSelector);
  const titleEl = header.querySelector<HTMLElement>(adapter.jobHeader.title.join(',')) ?? jobLink;
  const salaryEl = header.querySelector<HTMLElement>(adapter.jobHeader.salary.join(','));
  const companyEl = header.querySelector<HTMLElement>(adapter.jobHeader.company.join(','));

  const chatTitle = cleanMessageText(titleEl?.innerText ?? '').split('\n')[0] ?? '';
  const chatSalary = cleanMessageText(salaryEl?.innerText ?? '').split('\n')[0] ?? '';
  const chatCompany = cleanMessageText(companyEl?.innerText ?? '').split('\n')[0] ?? '';

  // 沟通页抓不到岗位栏时不要把整页的标题当成岗位名（三站首页/沟通页的 <title> 都不可信），
  // 宁愿交给后端按 URL 补全；只有详情页才用整页抽取的结果。
  const detailTitle = isJobDetailUrl(location.href) ? job.title : '';

  return {
    ...job,
    title: chatTitle || detailTitle,
    salary: chatSalary || job.salary,
    company: chatCompany || job.company,
    url: jobLink?.href || job.url,
  };
}

function applyGreetingReadyState(button: HTMLButtonElement, ready: boolean, offline = modelOffline) {
  button.disabled = !ready;
  button.style.opacity = ready ? '1' : '0.6';
  button.textContent = ready ? '生成打招呼语' : offline ? '生成打招呼语（桌面端未启动）' : '生成打招呼语（未配置模型）';
  button.title = ready ? '' : offline ? '先启动 JobDesk 桌面端' : '先在 app 的「模型」页添加平台并选择默认模型';
}

function applyReplyReadyState(button: HTMLButtonElement, ready: boolean, offline = modelOffline) {
  button.disabled = !ready;
  button.style.opacity = ready ? '1' : '0.6';
  button.textContent = ready ? 'AI 回复' : offline ? 'AI 回复（桌面端未启动）' : 'AI 回复（未配置模型）';
  button.title = ready ? '基于当前聊天记录生成多轮候选回复' : offline ? '先启动 JobDesk 桌面端' : '先在 app 的「模型」页添加平台并选择默认模型';
}


interface PopoverState {
  host: HTMLDivElement;
  shadow: ShadowRoot;
  anchor: HTMLButtonElement;
  activeScenario: ReplyScenario;
  requestSeq: number;
  /** 打开浮层时的会话指纹；生成/填入前与当前会话比对，切会话后作废 */
  jobFp: string;
  /** 生成中：同步置位，拦住 Enter/连点造成的并发模型调用 */
  busy: boolean;
  cleanup: () => void;
}

let activePopover: PopoverState | null = null;
let replyButtonResetTimer: ReturnType<typeof setTimeout> | undefined;

const POPOVER_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483647;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  color-scheme: light dark;
}

* {
  box-sizing: border-box;
}

.panel {
  --bg: #ffffff;
  --surface: #f5f7f9;
  --surface-hover: #edf7f7;
  --border: #e2e8f0;
  --text: #111827;
  --muted: #64748b;
  --accent: #00a6a6;
  --accent-strong: #008a8a;
  --accent-soft: rgba(0, 166, 166, 0.12);
  --strategy-bg: #f0fdfa;
  --strategy-border: #99f6e4;
  --strategy-text: #115e59;
  --danger-bg: #fef2f2;
  --danger-border: #fecaca;
  --danger-text: #b91c1c;
  --shadow: 0 12px 32px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.08);

  width: 392px;
  max-width: calc(100vw - 24px);
  max-height: min(520px, calc(100vh - 28px));
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  overflow: hidden;
  font-size: 13px;
  line-height: 1.5;
  animation: jobdesk-pop-in 0.14s ease-out;
}

@media (prefers-color-scheme: dark) {
  .panel {
    --bg: #181c24;
    --surface: #222733;
    --surface-hover: #1f3336;
    --border: #313847;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #14b8a6;
    --accent-strong: #0d9488;
    --accent-soft: rgba(20, 184, 166, 0.18);
    --strategy-bg: rgba(20, 184, 166, 0.12);
    --strategy-border: rgba(45, 212, 191, 0.32);
    --strategy-text: #99f6e4;
    --danger-bg: rgba(239, 68, 68, 0.14);
    --danger-border: rgba(248, 113, 113, 0.35);
    --danger-text: #fca5a5;
    --shadow: 0 16px 38px rgba(0, 0, 0, 0.48), 0 2px 10px rgba(0, 0, 0, 0.32);
  }
}

@keyframes jobdesk-pop-in {
  from { opacity: 0; transform: translateY(4px) scale(0.99); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 14px 9px;
  border-bottom: 1px solid var(--border);
}

.title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
}

.context-badge {
  font-size: 11px;
  color: var(--muted);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.close-btn {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}

.close-btn:hover {
  background: var(--surface);
  color: var(--text);
}

.controls {
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-bottom: 1px solid var(--border);
}

.scenarios {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scenario-btn {
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 500;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  transition: background-color 0.14s, border-color 0.14s, color 0.14s;
}

.scenario-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.scenario-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

.scenario-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.hint-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.hint-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  outline: none;
}

.hint-input::placeholder {
  color: var(--muted);
}

.hint-input:focus {
  border-color: var(--accent);
  background: var(--bg);
}

.go-btn {
  height: 30px;
  padding: 0 11px;
  border-radius: 7px;
  border: none;
  background: var(--accent);
  color: #ffffff;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.go-btn:hover {
  background: var(--accent-strong);
}

.go-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.body {
  padding: 12px 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.empty-tip {
  color: var(--muted);
  font-size: 12px;
  text-align: center;
  padding: 14px 6px;
}

.loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 18px 8px;
  color: var(--muted);
  font-size: 12px;
}

.spinner {
  width: 14px;
  height: 14px;
  border: 2px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: jobdesk-spin 0.7s linear infinite;
}

@keyframes jobdesk-spin {
  to { transform: rotate(360deg); }
}

.error-box {
  padding: 9px 11px;
  border-radius: 8px;
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  color: var(--danger-text);
  font-size: 12px;
  word-break: break-word;
}

.strategy {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--strategy-bg);
  border: 1px solid var(--strategy-border);
  color: var(--strategy-text);
  font-size: 12px;
}

.strategy-label {
  font-weight: 600;
  margin-right: 4px;
}

.replies {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.reply-card {
  width: 100%;
  text-align: left;
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition: border-color 0.14s, background-color 0.14s, transform 0.1s;
}

.reply-card:hover {
  border-color: var(--accent);
  background: var(--surface-hover);
}

.reply-card:active {
  transform: scale(0.995);
}

.reply-card.inserted {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.reply-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--muted);
}

.reply-action {
  color: var(--accent);
  font-weight: 500;
}

.reply-text {
  font-size: 13px;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}
`;

function positionPopover(host: HTMLDivElement, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const margin = 12;
  const panelWidth = Math.min(392, window.innerWidth - margin * 2);
  const panelHeight = host.offsetHeight || 260;

  let left = rect.right - panelWidth;
  if (left < margin) left = margin;
  if (left + panelWidth > window.innerWidth - margin) {
    left = Math.max(margin, window.innerWidth - panelWidth - margin);
  }

  let top = rect.top - panelHeight - 10;
  if (top < margin) {
    top = Math.min(window.innerHeight - panelHeight - margin, rect.bottom + 10);
  }
  top = Math.max(margin, top);

  host.style.left = `${Math.round(left)}px`;
  host.style.top = `${Math.round(top)}px`;
}

function closeReplyPopover() {
  if (!activePopover) return;
  activePopover.cleanup();
  activePopover.host.remove();
  activePopover = null;
}

function openReplyPopover(anchor: HTMLButtonElement) {
  if (activePopover) {
    closeReplyPopover();
    return;
  }

  const host = document.createElement('div');
  host.id = POPOVER_ID;
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = POPOVER_CSS;

  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'AI 多轮回复助手');

  const header = document.createElement('div');
  header.className = 'header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'title-wrap';
  const titleEl = document.createElement('span');
  titleEl.className = 'title';
  titleEl.textContent = 'AI 回复助手';
  const badgeEl = document.createElement('span');
  badgeEl.className = 'context-badge';
  titleWrap.append(titleEl, badgeEl);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'close-btn';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => closeReplyPopover());

  header.append(titleWrap, closeBtn);

  const controls = document.createElement('div');
  controls.className = 'controls';

  const scenariosWrap = document.createElement('div');
  scenariosWrap.className = 'scenarios';

  const hintRow = document.createElement('div');
  hintRow.className = 'hint-row';

  const hintInput = document.createElement('input');
  hintInput.type = 'text';
  hintInput.className = 'hint-input';
  hintInput.placeholder = '补充要点（可选，如：期望 25-30K、周三下午有空）';

  const goBtn = document.createElement('button');
  goBtn.type = 'button';
  goBtn.className = 'go-btn';
  goBtn.textContent = '生成';

  hintRow.append(hintInput, goBtn);
  controls.append(scenariosWrap, hintRow);

  const body = document.createElement('div');
  body.className = 'body';

  panel.append(header, controls, body);
  shadow.append(style, panel);
  document.body.appendChild(host);

  const onPointerDown = (event: PointerEvent) => {
    const path = event.composedPath();
    if (!path.includes(host) && !path.includes(anchor)) {
      closeReplyPopover();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeReplyPopover();
    }
  };
  const onViewportChange = () => {
    if (host.isConnected && anchor.isConnected) positionPopover(host, anchor);
  };

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('scroll', onViewportChange, true);

  const state: PopoverState = {
    host,
    shadow,
    anchor,
    activeScenario: 'auto',
    requestSeq: 0,
    jobFp: jobFingerprint(),
    busy: false,
    cleanup: () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    },
  };
  activePopover = state;

  const scenarioButtons = new Map<ReplyScenario, HTMLButtonElement>();
  const setActiveScenario = (scenario: ReplyScenario) => {
    state.activeScenario = scenario;
    for (const [key, btn] of scenarioButtons) {
      btn.classList.toggle('active', key === scenario);
    }
  };

  const setBusy = (busy: boolean) => {
    goBtn.disabled = busy;
    for (const btn of scenarioButtons.values()) btn.disabled = busy;
  };

  const updateBadge = (turns: ChatTurn[]) => {
    badgeEl.textContent = turns.length > 0 ? `已读 ${turns.length} 条对话` : '未检测到对话';
  };

  const renderEmptyTip = () => {
    body.replaceChildren();
    const tip = document.createElement('div');
    tip.className = 'empty-tip';
    tip.textContent = '点击上方场景按钮，立即结合简历与最近对话生成候选回复';
    body.appendChild(tip);
    positionPopover(host, anchor);
  };

  const renderLoading = () => {
    body.replaceChildren();
    const box = document.createElement('div');
    box.className = 'loading';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    const label = document.createElement('span');
    label.textContent = '正在结合简历与聊天记录生成…';
    box.append(spinner, label);
    body.appendChild(box);
    positionPopover(host, anchor);
  };

  // 把接口层的技术字符串翻译成能照做的提示：超时、连不上、上游 5xx 各自不同
  const describeReplyError = (raw?: string): string => {
    if (!raw) return '没有生成可用的候选回复，请重试。';
    if (/TimeoutError|timed out|Timeout/i.test(raw)) {
      return '生成超时（超过 120 秒）。可以换一个更快的模型，或点「重试」。';
    }
    if (/Failed to fetch|NetworkError|Load failed|ERR_|fetch failed/i.test(raw)) {
      return '连接不到桌面端：请确认 JobDesk 桌面端正在运行。';
    }
    if (/HTTP 5\d\d/.test(raw)) return '桌面端处理失败（上游模型异常），请稍后重试。';
    if (/HTTP 4\d\d/.test(raw)) return `请求被拒绝：${raw}`;
    return raw;
  };

  const renderError = (reason: string, onRetry?: () => void) => {
    body.replaceChildren();
    const errBox = document.createElement('div');
    errBox.className = 'error-box';
    errBox.textContent = reason;
    body.appendChild(errBox);

    // 失败后往往是一时超时或桌面端刚起来，给一个同场景重试入口，
    // 否则用户只能关掉浮层再点一次按钮
    if (onRetry) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'scenario-btn';
      retry.textContent = '重试';
      retry.addEventListener('click', onRetry);
      body.appendChild(retry);
    }
    positionPopover(host, anchor);
  };

  const renderResult = (result: ReplyResult) => {
    body.replaceChildren();

    if (result.strategy) {
      const strategyBox = document.createElement('div');
      strategyBox.className = 'strategy';
      const label = document.createElement('span');
      label.className = 'strategy-label';
      label.textContent = '沟通策略：';
      strategyBox.append(label, document.createTextNode(result.strategy));
      body.appendChild(strategyBox);
    }

    const list = document.createElement('div');
    list.className = 'replies';

    result.replies.forEach((replyText, index) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'reply-card';

      const meta = document.createElement('div');
      meta.className = 'reply-meta';
      const idx = document.createElement('span');
      idx.textContent = `候选 ${index + 1}`;
      const action = document.createElement('span');
      action.className = 'reply-action';
      action.textContent = '点击填入';
      meta.append(idx, action);

      const content = document.createElement('div');
      content.className = 'reply-text';
      content.textContent = replyText;

      card.append(meta, content);
      card.addEventListener('click', () => {
        // 生成期间用户可能已切到另一个会话：指纹不一致就作废，不许把 A 的回复填进 B
        if (activePopover !== state || jobFingerprint() !== state.jobFp) {
          action.textContent = '会话已切换，请重新生成';
          return;
        }
        const ok = insertText(replyText);
        if (!ok) {
          action.textContent = '未找到输入框';
          return;
        }
        card.classList.add('inserted');
        action.textContent = '已填入';
        clearTimeout(replyButtonResetTimer);
        anchor.textContent = '已填入';
        replyButtonResetTimer = setTimeout(() => {
          if (anchor.isConnected) applyReplyReadyState(anchor, Boolean(modelReady));
        }, 2000);
        setTimeout(() => {
          if (activePopover === state) closeReplyPopover();
        }, 260);
      });

      list.appendChild(card);
    });

    body.appendChild(list);
    positionPopover(host, anchor);
  };

  const triggerGenerate = async (scenario: ReplyScenario) => {
    // Enter / 连点必须在发请求前就被拦住：setBusy 只禁用了生成按钮，
    // 补充提示框一直可编辑，回车会直接再发一次模型请求（每次最长 120s，真实计费）
    if (state.busy) return;
    state.busy = true;
    setActiveScenario(scenario);
    const seq = ++state.requestSeq;

    const ready = await checkModelReady();
    if (seq !== state.requestSeq || activePopover !== state) return;
    if (!ready) {
      state.busy = false;
      renderError('还没有可用的模型：请先在 app 的「模型」页添加平台并选择默认模型。');
      return;
    }

    const messages = extractChatMessages(16);
    updateBadge(messages);
    if (messages.length === 0) {
      state.busy = false;
      renderError('未检测到当前窗口的聊天记录，请确认已打开具体对话后再试。');
      return;
    }

    setBusy(true);
    renderLoading();

    const jobAtRequest = currentJob();
    state.jobFp = jobFingerprint(jobAtRequest);
    try {
      const response = (await browser.runtime.sendMessage({
        type: 'GENERATE_REPLY',
        job: jobAtRequest,
        messages,
        scenario,
        hint: hintInput.value.trim(),
      })) as (Partial<ReplyResult> & { error?: string }) | undefined;

      if (seq !== state.requestSeq || activePopover !== state) return;
      if (jobFingerprint() !== state.jobFp) {
        renderError('会话已切换，本次候选已作废，请在当前会话重新生成。', () => void triggerGenerate(scenario));
        return;
      }

      if (response?.replies && response.replies.length > 0) {
        renderResult({
          replies: response.replies,
          strategy: response.strategy ?? '',
        });
      } else {
        renderError(describeReplyError(response?.error), () => void triggerGenerate(scenario));
      }
    } catch (err) {
      if (seq !== state.requestSeq || activePopover !== state) return;
      const raw = err instanceof Error ? err.message : String(err);
      renderError(describeReplyError(raw), () => void triggerGenerate(scenario));
    } finally {
      if (seq === state.requestSeq && activePopover === state) {
        setBusy(false);
      }
      state.busy = false;
    }
  };

  for (const item of SCENARIOS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scenario-btn';
    btn.textContent = item.label;
    btn.addEventListener('click', () => void triggerGenerate(item.key));
    scenarioButtons.set(item.key, btn);
    scenariosWrap.appendChild(btn);
  }

  goBtn.addEventListener('click', () => void triggerGenerate(state.activeScenario));
  hintInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      void triggerGenerate(state.activeScenario);
    }
  });

  setActiveScenario('auto');
  updateBadge(extractChatMessages(16));
  renderEmptyTip();
  requestAnimationFrame(() => positionPopover(host, anchor));
}


function syncButtonsReady(greetBtn: HTMLButtonElement, replyBtn: HTMLButtonElement, ready: boolean) {
  if (greetBtn.isConnected && greetBtn.dataset.busy !== '1') {
    applyGreetingReadyState(greetBtn, ready);
  }
  if (replyBtn.isConnected) {
    applyReplyReadyState(replyBtn, ready);
  }
}

function createBaseButtonStyle(background: string): string {
  return [
    'padding:6px 12px',
    'font:13px/1.2 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
    'color:#fff',
    `background:${background}`,
    'border:none',
    'border-radius:6px',
    'cursor:pointer',
    'box-shadow:0 2px 8px rgba(0,0,0,.18)',
    'white-space:nowrap',
  ].join(';');
}

function ensureButton() {
  const existingGroup = document.getElementById(ACTIONS_ID) as HTMLDivElement | null;
  const existingGreet = document.getElementById(BUTTON_ID) as HTMLButtonElement | null;
  const existingReply = document.getElementById(REPLY_BUTTON_ID) as HTMLButtonElement | null;
  const editor = findEditor();

  if (!editor) {
    if (existingGroup && existingGroup.style.position === 'fixed') existingGroup.remove();
    closeReplyPopover();
    return false;
  }

  if (existingGroup && existingGreet && existingReply) {
    // 如果之前因未配置模型处于禁用状态，缓存过期后自动复查，无需刷新页面即可恢复可用
    if (existingGreet.disabled && existingGreet.dataset.busy !== '1' && Date.now() - checkedAt >= 60_000) {
      void checkModelReady(true).then((ready) => syncButtonsReady(existingGreet, existingReply, ready));
    }
    return false;
  }

  existingGroup?.remove();
  existingGreet?.remove();
  existingReply?.remove();

  const group = document.createElement('div');
  group.id = ACTIONS_ID;
  group.style.cssText = [
    'position:fixed',
    'right:28px',
    'bottom:120px',
    'z-index:2147483646',
    'display:inline-flex',
    'align-items:center',
    'gap:6px',
  ].join(';');

  const greetButton = document.createElement('button');
  greetButton.id = BUTTON_ID;
  greetButton.type = 'button';
  greetButton.textContent = '生成打招呼语';
  greetButton.style.cssText = createBaseButtonStyle('#00a6a6');
  greetButton.disabled = true;
  greetButton.style.opacity = '0.6';

  const replyButton = document.createElement('button');
  replyButton.id = REPLY_BUTTON_ID;
  replyButton.type = 'button';
  replyButton.textContent = 'AI 回复';
  replyButton.style.cssText = createBaseButtonStyle('#0f766e');
  replyButton.disabled = true;
  replyButton.style.opacity = '0.6';

  void checkModelReady().then((ready) => syncButtonsReady(greetButton, replyButton, ready));

  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  // 生成代次：重置定时器与按钮状态都按代次写回，迟到的旧定时器不许动新一轮的状态
  let greetGeneration = 0;
  const scheduleGreetReset = (generation: number, delay: number) => {
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      if (generation !== greetGeneration) return;
      greetButton.dataset.busy = '';
      if (greetButton.isConnected) applyGreetingReadyState(greetButton, Boolean(modelReady));
    }, delay);
  };
  greetButton.addEventListener('click', async () => {
    if (greetButton.dataset.busy === '1') return;
    const generation = ++greetGeneration;
    clearTimeout(resetTimer);
    greetButton.dataset.busy = '1';
    greetButton.disabled = true;

    const ready = await checkModelReady();
    if (!ready) {
      // 不在这里另设定时器：finally 会统一安排重置并清掉本定时器变量——此前两处各设一个时
      // 第一个成孤儿无法清除，会在 2 秒时提前解锁并发起第二次生成
      greetButton.textContent = '先在 app 里配置模型';
      return;
    }

    greetButton.textContent = '生成中…';
    const jobAtClick = currentJob();
    const fpAtClick = jobFingerprint(jobAtClick);
    const editorAtClick = findEditor();
    try {
      const result = (await browser.runtime.sendMessage({ type: 'GENERATE_GREETING', job: jobAtClick })) as
        | { text?: string; error?: string; assessment?: { level?: string; gaps?: string[] }; violations?: string[] }
        | undefined;
      // 等待期间切了会话（最长 120 秒）：文案是给旧会话的，不许填进新输入框
      const editorNow = findEditor();
      if (editorAtClick && (!editorNow || !editorNow.isConnected || editorNow !== editorAtClick || jobFingerprint() !== fpAtClick)) {
        greetButton.textContent = '会话已切换，未填入';
        greetButton.title = '生成期间会话已变化，请在当前会话重新生成';
        return;
      }
      if (result?.text) {
        const ok = insertText(result.text);
        if (ok) {
          const low = result.assessment?.level === 'low';
          const violations = result.violations ?? [];
          greetButton.textContent = '已填入';
          if (low) greetButton.textContent = '已填入（跨栈自荐）';
          if (violations.length) greetButton.textContent = '已填入（需检查）';
          greetButton.title = '';
          if (low) greetButton.title = `简历缺：${(result.assessment?.gaps ?? []).join('、')}`;
          if (violations.length) greetButton.title = `内容里仍提到 ${violations.join('、')}，请手动改掉再发`;
        } else {
          greetButton.textContent = '未找到输入框';
          greetButton.title = '请先打开聊天输入框再试';
        }
      } else {
        const reason = result?.error ?? '没有返回内容';
        greetButton.textContent = '生成失败（悬停看原因）';
        greetButton.title = reason;
        console.warn('[jobdesk] 生成打招呼语失败:', reason);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      greetButton.textContent = '生成失败（悬停看原因）';
      greetButton.title = reason;
      console.warn('[jobdesk] 生成打招呼语失败:', reason);
    } finally {
      if (generation === greetGeneration) scheduleGreetReset(generation, 2000);
    }
  });

  replyButton.addEventListener('click', () => {
    if (replyButton.disabled) return;
    openReplyPopover(replyButton);
  });

  group.append(greetButton, replyButton);

  const send = findSendButton();
  if (send?.parentElement) {
    group.style.position = 'static';
    group.style.marginLeft = '8px';
    group.style.verticalAlign = 'middle';
    send.parentElement.insertBefore(group, send.nextSibling);
  } else {
    document.body.appendChild(group);
  }
  return true;
}
