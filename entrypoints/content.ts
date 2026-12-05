import { diagnose, extractJobInfo } from '@/lib/boss/extract.ts';
import type { ContentMessage, JobInfo } from '@/lib/boss/messages.ts';

export default defineContentScript({
  matches: ['*://*.zhipin.com/job_detail/*'],
  runAt: 'document_idle',
  main() {
    // 侧边栏按需来问，同步返回当前 DOM 里的岗位信息
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      const type = (message as ContentMessage | undefined)?.type;
      if (type === 'GET_JOB_INFO') {
        sendResponse(extractJobInfo());
        return;
      }
      if (type === 'DIAGNOSE') {
        sendResponse(diagnose());
      }
    });

    // 数据不落浏览器存储：交给 background 统一上报到 app
    const send = (job: JobInfo, visit: boolean) => {
      browser.runtime.sendMessage({ type: 'RECORD_JOB', job, visit }).catch(() => {});
    };

    let postedBase = false;
    let postedFull = false;

    const collect = () => {
      const job = extractJobInfo();
      if (!job.title && !job.description) return false;

      const full = Boolean(job.description);
      if (!postedBase) {
        postedBase = true;
        send(job, true);
      } else if (full && !postedFull) {
        send(job, false);
      }
      if (full) postedFull = true;

      return postedFull;
    };

    if (collect()) return;
    if (!document.body) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      clearTimeout(stopTimer);
      observer.disconnect();
    };

    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!collect()) return;
        stop();
        browser.runtime.sendMessage({ type: 'JOB_INFO_UPDATED' }).catch(() => {});
      }, 400);
    });

    observer.observe(document.body, { childList: true, subtree: true });
    stopTimer = setTimeout(stop, 15_000);
    window.addEventListener('pagehide', stop, { once: true });
  },
});
