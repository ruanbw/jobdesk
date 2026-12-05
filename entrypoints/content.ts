import { extractJobInfo } from '@/lib/boss/extract.ts';
import type { ContentMessage } from '@/lib/boss/messages.ts';

export default defineContentScript({
  matches: ['*://*.zhipin.com/job_detail/*'],
  runAt: 'document_idle',
  main() {
    // 侧边栏按需来问，同步返回当前 DOM 里的岗位信息
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if ((message as ContentMessage | undefined)?.type !== 'GET_JOB_INFO') return;
      sendResponse(extractJobInfo());
    });

    // 职位描述常是异步渲染的：描述还没出现时盯着 DOM，抓到就通知面板
    if (extractJobInfo().description) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!extractJobInfo().description) return;
        observer.disconnect();
        browser.runtime.sendMessage({ type: 'JOB_INFO_UPDATED' }).catch(() => {});
      }, 400);
    });

    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 15_000);
  },
});
