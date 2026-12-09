import { diagnose, extractJobInfo } from '@/lib/jobdesk/extract.ts';
import type { JobInfo } from '@/lib/jobdesk/messages.ts';
import { isJobDetailUrl } from '@/lib/jobdesk/sources.ts';

export default defineContentScript({
  // 三站整站注入：详情页多是 SPA 跳转，只匹配详情 URL 时从列表点进来根本不会注入。
  // 是否详情页由脚本内 isJobDetailUrl(location.href) 守门。
  matches: ['*://*.zhipin.com/*', '*://*.liepin.com/*', '*://*.zhaopin.com/*'],
  runAt: 'document_idle',
  main() {
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      const type = (message as { type?: string } | undefined)?.type;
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
    let currentUrl = location.href;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let observer: MutationObserver | null = null;

    const isDetail = () => isJobDetailUrl(location.href);

    const collect = (): boolean => {
      if (disposed || !isDetail()) return false;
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

    const stopObserver = () => {
      clearTimeout(timer);
      observer?.disconnect();
      observer = null;
    };

    const startObserver = () => {
      if (disposed || observer || !document.body) return;
      observer = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (disposed) return;
          if (!collect()) return;
          // 本页采集完成可以停观察，但 URL 轮询保留：SPA 跳到下一个详情页要重新采集
          stopObserver();
          browser.runtime.sendMessage({ type: 'JOB_INFO_UPDATED' }).catch(() => {});
        }, 400);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      // 不再 15 秒永久停采：JD 慢渲染超过 15 秒也应能入队（Observer 持续到整页卸载或采满）
    };

    const resetForRoute = () => {
      postedBase = false;
      postedFull = false;
      stopObserver();
      if (!isDetail()) return;
      if (collect()) {
        browser.runtime.sendMessage({ type: 'JOB_INFO_UPDATED' }).catch(() => {});
        return;
      }
      startObserver();
    };

    const onRouteMaybeChanged = () => {
      if (location.href === currentUrl) return;
      currentUrl = location.href;
      resetForRoute();
    };

    window.addEventListener('popstate', onRouteMaybeChanged);
    window.addEventListener('hashchange', onRouteMaybeChanged);
    // pushState/replaceState 不触发 popstate，低频轮询兜底（详情页才真正采集，空转成本低）
    const urlTimer = setInterval(onRouteMaybeChanged, 800);

    resetForRoute();

    window.addEventListener(
      'pagehide',
      () => {
        disposed = true;
        clearInterval(urlTimer);
        window.removeEventListener('popstate', onRouteMaybeChanged);
        window.removeEventListener('hashchange', onRouteMaybeChanged);
        stopObserver();
      },
      { once: true },
    );
  },
});
