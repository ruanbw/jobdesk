import { extractJobInfo } from '@/lib/boss/extract.ts';
import { recordVisit, updateSnapshot } from '@/lib/boss/history.ts';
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

    // 打开岗位页就记一条历史；职位描述异步渲染时再补一次完整快照（不计访问次数）
    let recordedBase = false;
    let recordedFull = false;

    const collect = () => {
      const job = extractJobInfo();
      if (!job.title && !job.description) return false;

      if (!recordedBase) {
        recordedBase = true;
        void recordVisit(job);
      } else if (!recordedFull && job.description) {
        void updateSnapshot(job);
      }
      if (job.description) recordedFull = true;

      return recordedFull;
    };

    if (collect()) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!collect()) return;
        observer.disconnect();
        browser.runtime.sendMessage({ type: 'JOB_INFO_UPDATED' }).catch(() => {});
      }, 400);
    });

    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 15_000);
  },
});
