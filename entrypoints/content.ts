import { diagnose, extractJobInfo } from '@/lib/jobdesk/extract.ts';
import type { JobInfo } from '@/lib/jobdesk/messages.ts';
import { isJobDetailUrl, jobId } from '@/lib/jobdesk/sources.ts';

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

    // 路由键按「来源 + 岗位 ID」而不是整条 href：仅查询参数/哈希变化（埋点参数、锚点）
    // 不是新路由，不重复计一次 visit；SPA 先改 URL 后渲染时旧 DOM 也不会被记到新 URL 下（见 collect 的身份门控）。
    const routeKeyOf = (url: string): string => {
      if (!isJobDetailUrl(url)) return '';
      const id = jobId(url);
      return id ? id : url;
    };

    // 页面里若有 canonical，其岗位 ID 必须与当前 URL 一致——SPA 切换瞬间 DOM 还是上一个岗位，
    // canonical 已随新页面更新时，这道门挡住用旧标题/描述给新 URL 建档。无 canonical 则放行走观察者去抖。
    const pageIdentityMatches = (routeKey: string): boolean => {
      const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
      if (!canonical) return true;
      const canonicalId = jobId(canonical);
      return !canonicalId || canonicalId === routeKey;
    };

    let postedBase = false;
    let postedDescLength = 0;
    let currentKey = routeKeyOf(location.href);
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let observer: MutationObserver | null = null;
    let urlTimer: ReturnType<typeof setInterval> | undefined;

    const isDetail = () => routeKeyOf(location.href) !== '';

    // 已确认的入队才算已发：background 在入队成功后回 queued=true 再单独报告 flush 结果，
    // 桌面端离线时 flush 失败只是没送达、数据已落袋，不该让内容脚本重发；
    // 真没拿到确认（通道失败/背景报错响应）则不标记，下一次去抖/重试还会再来。
    const send = async (job: JobInfo, visit: boolean): Promise<boolean> => {
      try {
        const res = (await browser.runtime.sendMessage({ type: 'RECORD_JOB', job, visit })) as
          | { queued?: boolean }
          | undefined;
        return res?.queued === true;
      } catch {
        return false;
      }
    };

    let collecting = false;
    const collect = async (): Promise<void> => {
      if (disposed || collecting) return;
      const keyAtStart = routeKeyOf(location.href);
      if (!keyAtStart) return;
      collecting = true;
      try {
        const job = extractJobInfo();
        const key = routeKeyOf(location.href);
        if (!key || key !== keyAtStart || key !== currentKey) return;
        if (!job.title && !job.description) return;
        // SPA 切换瞬间 DOM 仍是上一岗位时绝不入队：等观察者去抖后的下一轮（新 DOM 稳定）
        if (!pageIdentityMatches(key)) return;

        const descLength = job.description.length;
        if (!postedBase) {
          if (await send(job, true)) {
            if (routeKeyOf(location.href) === key) {
              postedBase = true;
              postedDescLength = descLength;
              browser.runtime.sendMessage({ type: 'JOB_INFO_UPDATED' }).catch(() => {});
            }
          }
          return;
        }
        // 首个非空描述可能只是骨架/预览残段：描述明显长起来时补发纠正版（visit=false 不重复计次）。
        // 此前以「描述非空」代替「描述完整」直接停采，完整 JD 慢渲染后永远补不回来。
        if (descLength > postedDescLength + Math.max(200, Math.floor(postedDescLength * 0.5))) {
          if (await send(job, false)) {
            if (routeKeyOf(location.href) === key) {
              postedDescLength = descLength;
              browser.runtime.sendMessage({ type: 'JOB_INFO_UPDATED' }).catch(() => {});
            }
          }
        }
      } finally {
        collecting = false;
      }
    };

    const scheduleRetry = () => {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (!disposed) void collect();
      }, 2000);
    };

    const stopObserver = () => {
      clearTimeout(timer);
      clearTimeout(retryTimer);
      observer?.disconnect();
      observer = null;
    };

    const startObserver = () => {
      if (disposed || observer || !document.body) return;
      observer = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (disposed) return;
          void collect().then(() => {
            // 未拿到入队确认（基线还没发出去）时安排退避重试，别等下一次 DOM 变化才再试
            if (!disposed && !postedBase && isDetail()) scheduleRetry();
          });
        }, 400);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    };

    const resetForRoute = (collectImmediately: boolean) => {
      postedBase = false;
      postedDescLength = 0;
      stopObserver();
      if (!isDetail()) return;
      // SPA 切路由时 URL 已变、DOM 还是旧的：不能立即采集，先起观察者等新 DOM 稳定（400ms 去抖）；
      // collectImmediately 只用于首次注入（整页加载，DOM 即当前页），身份门控在 collect 内
      if (collectImmediately) void collect();
      startObserver();
    };

    const onRouteMaybeChanged = () => {
      const key = routeKeyOf(location.href);
      if (key === currentKey) return;
      currentKey = key;
      resetForRoute(false);
    };

    const onPopState = () => onRouteMaybeChanged();
    const onHashChange = () => onRouteMaybeChanged();

    const start = () => {
      if (disposed) return;
      window.addEventListener('popstate', onPopState);
      window.addEventListener('hashchange', onHashChange);
      urlTimer = setInterval(onRouteMaybeChanged, 800);
      currentKey = routeKeyOf(location.href);
      resetForRoute(true);
    };

    const dispose = () => {
      disposed = true;
      clearInterval(urlTimer);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', onHashChange);
      stopObserver();
    };

    window.addEventListener('pagehide', dispose, { once: true });
    // bfcache 恢复：文档没重建但监听器/轮询已被 pagehide 清掉时，pageshow 时重新拉起（一次性销毁会让恢复后采集全灭）
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      disposed = false;
      start();
    });

    start();
  },
});
