import { extractJobInfo } from '@/lib/boss/extract.ts';
import type { JobInfo } from '@/lib/boss/messages.ts';

const BUTTON_ID = 'boss-greeting-button';

export default defineContentScript({
  matches: ['*://*.zhipin.com/*'],
  runAt: 'document_idle',
  main() {
    // 侧边栏生成完成后，把文本填进沟通窗口的输入框
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      const payload = message as { type?: string; text?: string } | undefined;
      if (payload?.type !== 'INSERT_TEXT' || !payload.text) return;
      sendResponse({ ok: insertText(payload.text) });
    });

    // 页面是 SPA，沟通窗口随时开关：防抖监听 DOM 变化 + 低频兜底检查，避免高频布局重排
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleEnsure = () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => ensureButton(), 300);
    };

    ensureButton();
    const timer = setInterval(ensureButton, 2500);
    const observer = new MutationObserver(scheduleEnsure);
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }

    window.addEventListener(
      'pagehide',
      () => {
        clearTimeout(debounceTimer);
        clearInterval(timer);
        observer.disconnect();
      },
      { once: true },
    );
  },
});

function isVisible(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function findSendButton(): HTMLElement | null {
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
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>('[contenteditable="true"], textarea'),
  ).filter(isVisible);
  if (!candidates.length) return null;

  const send = findSendButton();
  const container = send?.closest<HTMLElement>('[class*="chat"], [class*="dialog"], [class*="window"], [class*="conversation"]');
  if (container) {
    const inside = candidates.find((el) => container.contains(el));
    if (inside) return inside;
  }
  return candidates[candidates.length - 1] ?? null;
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
    // 落到下面的兜底
  }

  editor.textContent = text;
  editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
  return true;
}

/** 当前页面能拿到的岗位信息：岗位页用抓取器，沟通页退化为页面上的岗位标题 */
// 模型状态缓存 60 秒，避免每次挂按钮都问 app
let modelReady: boolean | null = null;
let checkedAt = 0;

async function checkModelReady(force = false): Promise<boolean> {
  if (!force && modelReady !== null && Date.now() - checkedAt < 60_000) return modelReady;

  try {
    const result = (await browser.runtime.sendMessage({ type: 'MODEL_STATUS' })) as { ready?: boolean } | undefined;
    modelReady = Boolean(result?.ready);
  } catch {
    modelReady = false;
  }
  checkedAt = Date.now();
  return modelReady;
}

function currentJob(): JobInfo {
  const job = extractJobInfo();
  if (job.title || job.description) return job;

  const titleEl = document.querySelector<HTMLElement>('[class*="job-name"], [class*="job-title"], [class*="position"]');
  return { ...job, title: (titleEl?.innerText ?? '').trim().split('\n')[0] ?? '' };
}

function applyReadyState(button: HTMLButtonElement, ready: boolean) {
  button.disabled = !ready;
  button.style.opacity = ready ? '1' : '0.6';
  button.textContent = ready ? '生成打招呼语' : '生成打招呼语（未配置模型）';
  button.title = ready ? '' : '先在 app 的「模型」页添加平台并选择默认模型';
}

function ensureButton() {
  const existing = document.getElementById(BUTTON_ID) as HTMLButtonElement | null;
  const editor = findEditor();
  if (!editor) {
    // 沟通窗口已关闭时移除悬浮按钮
    if (existing && existing.style.position === 'fixed') existing.remove();
    return false;
  }
  if (existing) {
    // 如果之前因未配置模型处于禁用状态，缓存过期后自动复查，无需刷新页面即可恢复可用
    if (existing.disabled && existing.dataset.busy !== '1' && Date.now() - checkedAt >= 60_000) {
      void checkModelReady(true).then((ready) => {
        if (existing.isConnected && existing.dataset.busy !== '1') applyReadyState(existing, ready);
      });
    }
    return false;
  }

  const button = document.createElement('button');
  button.id = BUTTON_ID;
  button.type = 'button';
  button.textContent = '生成打招呼语';
  button.style.cssText = [
    'position:fixed',
    'right:28px',
    'bottom:120px',
    'z-index:2147483647',
    'padding:6px 12px',
    'font:13px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
    'color:#fff',
    'background:#00a6a6',
    'border:none',
    'border-radius:6px',
    'cursor:pointer',
    'box-shadow:0 2px 8px rgba(0,0,0,.2)',
  ].join(';');

  // 没有可用模型时禁用，别让用户点了才发现
  button.disabled = true;
  button.style.opacity = '0.6';
  void checkModelReady().then((ready) => {
    if (button.isConnected && button.dataset.busy !== '1') applyReadyState(button, ready);
  });

  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener('click', async () => {
    if (button.dataset.busy === '1') return;
    clearTimeout(resetTimer);
    button.dataset.busy = '1';
    button.disabled = true;

    const ready = await checkModelReady();
    if (!ready) {
      button.textContent = '先在 app 里配置模型';
      resetTimer = setTimeout(() => {
        button.dataset.busy = '';
        if (button.isConnected) applyReadyState(button, false);
      }, 2500);
      return;
    }

    button.textContent = '生成中…';
    try {
      const result = (await browser.runtime.sendMessage({ type: 'GENERATE_GREETING', job: currentJob() })) as
        | { text?: string; error?: string; assessment?: { level?: string; gaps?: string[] }; violations?: string[] }
        | undefined;
      if (result?.text) {
        const ok = insertText(result.text);
        if (!ok) {
          button.textContent = '未找到输入框';
          button.title = '请先打开聊天输入框再试';
        } else {
          const low = result.assessment?.level === 'low';
          const violations = result.violations ?? [];
          button.textContent = violations.length ? '已填入（需检查）' : low ? '已填入（跨栈自荐）' : '已填入';
          button.title = violations.length
            ? `内容里仍提到 ${violations.join('、')}，请手动改掉再发`
            : low
              ? `简历缺：${(result.assessment?.gaps ?? []).join('、')}`
              : '';
        }
      } else {
        const reason = result?.error ?? '没有返回内容';
        button.textContent = '生成失败（悬停看原因）';
        button.title = reason;
        console.warn('[boss] 生成打招呼语失败:', reason);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      button.textContent = '生成失败（悬停看原因）';
      button.title = reason;
      console.warn('[boss] 生成打招呼语失败:', reason);
    } finally {
      resetTimer = setTimeout(() => {
        button.dataset.busy = '';
        if (button.isConnected) applyReadyState(button, Boolean(modelReady));
      }, 2000);
    }
  });

  // 优先贴在发送按钮旁，找不到就浮在右下角
  const send = findSendButton();
  if (send?.parentElement) {
    button.style.position = 'static';
    button.style.marginLeft = '8px';
    send.parentElement.insertBefore(button, send.nextSibling);
  } else {
    document.body.appendChild(button);
  }
  return true;
}
