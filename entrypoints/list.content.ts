import {
  DEFAULT_FILTER_RULES,
  loadCachedFilterRules,
  normalizeFilterRules,
  watchFilterRulesChanges,
  type FilterRules,
  type ListContext,
  type ViewedJobSummary,
} from '@/lib/api.ts';
import { evaluateJobCard } from '@/lib/jobdesk/filter.ts';
import {
  absoluteUrl,
  cardJobId,
  currentListAdapter,
  isJobCardLink,
  salaryFromText,
  sourceOf,
} from '@/lib/jobdesk/list-adapter.ts';
import { JOB_SOURCES, tintColor, type JobSource } from '@/lib/jobdesk/sources.ts';
import { jobId } from '@/lib/jobdesk/url.ts';

const STYLE_ID = 'jobdesk-list-filter-style';
const HOST_ID = 'jobdesk-list-filter-host';
const BAR_CLASS = 'jobdesk-lf-bar';
const CLASS_VIEWED_DIM = 'jobdesk-lf-viewed-dim';
const CLASS_FLAGGED_DIM = 'jobdesk-lf-flagged-dim';
const CLASS_HIDDEN = 'jobdesk-lf-hidden';

const NOISE_CARD_CLASS_RE = /(?:^|[-_])(list|container|header|footer|body|left|right|info|tag|title|salary|company|desc|icon|btn|bar)(?:$|[-_])/i;

const ACTIVE_PHRASE_RE =
  /(?:刚刚活跃|今日活跃|今天活跃|昨日活跃|昨天活跃|本周活跃|本月活跃|半年前活跃|近半年活跃|半年内活跃|一年前活跃|1年前活跃|\d+\s*年前活跃|年前活跃|近?\s*(?:[2-9]|1[0-2]|[二两三四五六七八九十])\s*个?月(?:内|前)?\s*活跃|很久未活跃|长期未活跃|长时间未活跃|半年前|半年内|\d+\s*(?:分钟|小时|天|日)前在线|刚刚在线|当前在线|在线)/;

interface ScanStats {
  total: number;
  viewed: number;
  flagged: number;
  hidden: number;
}

/** 是否为三站列表页（详情/聊天页不算）。决定工具条挂载与卡片扫描的开关。 */
export function isListPageUrl(url: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (/zhipin\.com$/i.test(u.hostname)) {
      return /\/web\/geek\/(?:job|jobs|recommend)(?:\/|$)/.test(u.pathname) || /\/c\d+(?:\/|$)/.test(u.pathname);
    }
    if (/liepin\.com$/i.test(u.hostname)) {
      return /(?:^|\/)zhaopin(?:\/|$)/.test(u.pathname);
    }
    if (/zhaopin\.com$/i.test(u.hostname)) {
      if (/^sou\./i.test(u.hostname)) return true;
      return /\/(?:jobs|sou)(?:\/|$)/.test(u.pathname);
    }
  } catch {
    return false;
  }
  return false;
}

interface FilterState {
  /** 当前 URL 是否列表页；SPA 跳走后工具条隐藏、扫描停用 */
  listActive: boolean;
  rules: FilterRules;
  viewedJobs: Record<string, ViewedJobSummary>;
  online: boolean;
  hideFlagged: boolean;
  hideViewed: boolean;
  collapsed: boolean;
  refreshing: boolean;
  refreshTip: string;
  stats: ScanStats;
  userToggledHideFlagged: boolean;
}

export default defineContentScript({
  // 整站注入 + isListPageUrl 守门：列表页多是 SPA 跳转，只匹配列表 URL 时从详情页点进来不会注入、
  // 从列表页跳去详情页工具条还会残留。是否列表页由脚本内判断（见 isListPageUrl）。
  matches: ['*://*.zhipin.com/*', '*://*.liepin.com/*', '*://*.zhaopin.com/*'],
  runAt: 'document_idle',
  main() {
    if (!document.body) return;

    ensurePageStyles();

    const state: FilterState = {
      listActive: isListPageUrl(location.href),
      rules: {
        ...DEFAULT_FILTER_RULES,
        excludeCompanies: [...DEFAULT_FILTER_RULES.excludeCompanies],
        excludeKeywords: [...DEFAULT_FILTER_RULES.excludeKeywords],
      },
      viewedJobs: {},
      online: true,
      hideFlagged: DEFAULT_FILTER_RULES.autoHideFlagged,
      hideViewed: false,
      collapsed: false,
      refreshing: false,
      refreshTip: '',
      stats: { total: 0, viewed: 0, flagged: 0, hidden: 0 },
      userToggledHideFlagged: false,
    };

    let scanTimer: ReturnType<typeof setTimeout> | undefined;
    let tipTimer: ReturnType<typeof setTimeout> | undefined;
    let lastContextFetchAt = 0;
    let contextSeq = 0;
    let disposed = false;

    // 工具条可重挂：bfcache 恢复（pageshow persisted）时旧实例已被 pagehide 销毁，需重新 mountFloatingBar
    const toolbarHandlers = {
      onToggleHideFlagged: () => {
        state.hideFlagged = !state.hideFlagged;
        state.userToggledHideFlagged = true;
        scanAllCards();
      },
      onToggleHideViewed: () => {
        state.hideViewed = !state.hideViewed;
        scanAllCards();
      },
      onRefresh: () => {
        void refreshContext(true);
      },
      onOpenSettings: () => {
        browser.runtime.sendMessage({ type: 'OPEN_OPTIONS' }).catch(() => {});
      },
      onToggleCollapse: () => {
        state.collapsed = !state.collapsed;
        toolbar.render(state);
      },
    };
    let toolbar = mountFloatingBar(toolbarHandlers);

    function showTip(text: string) {
      state.refreshTip = text;
      toolbar.render(state);
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => {
        if (disposed) return;
        state.refreshTip = '';
        toolbar.render(state);
      }, 2200);
    }

    function scanAllCards() {
      if (disposed) return;
      if (!isListPageUrl(location.href)) {
        state.listActive = false;
        toolbar.render(state);
        return;
      }
      state.listActive = true;
      const cards = findJobCards();
      const source = sourceOf(location.href);
      let viewed = 0;
      let flagged = 0;
      let hidden = 0;

      for (const card of cards) {
        const extracted = extractCard(card);
        const viewedInfo = lookupViewed(state.viewedJobs, extracted.id);
        const evaluation = evaluateJobCard(extracted, state.rules);

        if (viewedInfo) viewed += 1;
        if (evaluation.flagged) flagged += 1;

        const shouldHide =
          (state.hideFlagged && evaluation.flagged) || (state.hideViewed && Boolean(viewedInfo));
        if (shouldHide) hidden += 1;

        applyCardDecoration(card, {
          source,
          viewed: viewedInfo,
          reasons: evaluation.reasons,
          flagged: evaluation.flagged,
          dimViewed: state.rules.dimViewed,
          hidden: shouldHide,
        });
      }

      state.stats = {
        total: cards.length,
        viewed,
        flagged,
        hidden,
      };
      toolbar.render(state);
    }

    function scheduleScan(delay = 220) {
      clearTimeout(scanTimer);
      scanTimer = setTimeout(scanAllCards, delay);
    }

    async function refreshContext(manual = false) {
      if (disposed || !isListPageUrl(location.href)) return;
      const now = Date.now();
      if (!manual && now - lastContextFetchAt < 2500) return;
      lastContextFetchAt = now;
      const seq = ++contextSeq;

      if (manual) {
        state.refreshing = true;
        toolbar.render(state);
      }

      try {
        const response = (await browser.runtime.sendMessage({ type: 'GET_LIST_CONTEXT' })) as
          | (ListContext & { error?: string })
          | undefined;
        if (disposed || seq !== contextSeq) return;
        if (response && !response.error && response.filterRules) {
          state.online = Boolean(response.online);
          // 岗位列表没拉到时（online=false）保留上一份已看记录，
          // 否则一次超时就会把所有「已看 N 次」徐标与隐藏状态清空
          if (response.online) {
            // 合并而不是整表替换：在途请求期间点过的卡片本地已 +1，远端快照还不知道，
            // 整表替换会把刚点击的「已看」徽标冲掉直到下次刷新。本地记录按 visits 取大留存。
            const remote = response.viewedJobs ?? {};
            const merged: FilterState['viewedJobs'] = { ...remote };
            for (const [id, local] of Object.entries(state.viewedJobs)) {
              const remoteEntry = remote[id];
              merged[id] = remoteEntry
                ? { ...local, ...remoteEntry, visits: Math.max(local.visits, remoteEntry.visits) }
                : local;
            }
            state.viewedJobs = merged;
          }
          state.rules = normalizeFilterRules(response.filterRules);
          if (!state.userToggledHideFlagged || manual) {
            state.hideFlagged = state.rules.autoHideFlagged;
            if (manual) state.userToggledHideFlagged = false;
          }
          scanAllCards();
          if (manual) {
            showTip(state.online ? '规则与浏览记录已刷新' : '桌面端未连接，已使用上次的规则');
          }
          return;
        }
      } catch {
        // 桌面端不可达属于预期分支：下文统一回退到本地缓存规则，无需上报
      } finally {
        // 最新序号的任意一次刷新完成都要答复 refreshing：手动刷新被自动刷新（切回标签页）顶替序号后，
        // 自动路径不会置 refreshing=true，旧实现只在「手动且最新」时清，按钮会永久卡在「刷新中…」
        if (!disposed && seq === contextSeq) {
          state.refreshing = false;
          toolbar.render(state);
        }
      }
      if (seq !== contextSeq) return;

      const cached = await loadCachedFilterRules().catch(() => DEFAULT_FILTER_RULES);
      if (disposed || seq !== contextSeq) return;
      state.online = false;
      state.rules = normalizeFilterRules(cached);
      if (!state.userToggledHideFlagged) {
        state.hideFlagged = state.rules.autoHideFlagged;
      }
      scanAllCards();
      if (manual) {
        showTip('已使用上次的规则');
      }
    }

    const onDocumentClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.closest(`#${HOST_ID}`)) return;
      const link = target.closest<HTMLAnchorElement>(currentListAdapter().linkSelector);
      if (!link) return;
      const href = absoluteUrl(link.getAttribute('href') || link.href || '');
      if (!href || !isJobCardLink(href)) return;
      const id = jobId(href);
      if (!id) return;
      const prev = state.viewedJobs[id];
      state.viewedJobs[id] = {
        id,
        visits: (prev?.visits ?? 0) + 1,
        title: prev?.title || cleanText(link.textContent || ''),
      };
      scheduleScan(80);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshContext(false);
      }
    };

    let unwatchRules = () => {};
    const startWatchRules = () => {
      unwatchRules = watchFilterRulesChanges((nextRules) => {
      if (disposed) return;
      state.rules = nextRules;
      if (!state.userToggledHideFlagged) {
        state.hideFlagged = nextRules.autoHideFlagged;
      }
        scanAllCards();
      });
    };

    let observer: MutationObserver | null = null;
    const startObserver = () => {
      observer?.disconnect();
      observer = new MutationObserver((mutations) => {
      if (!hasExternalMutations(mutations)) return;
      scheduleScan(240);
    });
    // 虚拟列表复用 DOM 节点时只改文本不增删子节点：characterData 一并观察，徽标才不会滞留旧状态
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    };

    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('visibilitychange', onVisibilityChange);

    void loadCachedFilterRules()
      .then((cached) => {
        if (disposed) return;
        state.rules = normalizeFilterRules(cached);
        state.hideFlagged = state.rules.autoHideFlagged;
        scanAllCards();
      })
      .finally(() => {
        void refreshContext(false);
      });

    // SPA 路由变化：进列表页时挂载工具条并刷新规则，离开时隐藏（scanAllCards 的守门也会兜底）
    let currentHref = location.href;
    const onRouteMaybeChanged = () => {
      if (location.href === currentHref) return;
      currentHref = location.href;
      const active = isListPageUrl(currentHref);
      if (active === state.listActive) return;
      state.listActive = active;
      toolbar.render(state);
      if (active) {
        void refreshContext(false);
        scheduleScan(120);
      }
    };
    let routeTimer: ReturnType<typeof setInterval> | undefined;
    const startRouteWatching = () => {
      window.addEventListener('popstate', onRouteMaybeChanged);
      window.addEventListener('hashchange', onRouteMaybeChanged);
      clearInterval(routeTimer);
      routeTimer = setInterval(onRouteMaybeChanged, 800);
    };

    // 启停做成幂等的一对：pagehide 销毁后 pageshow(persisted) 从 bfcache 恢复时重新拉起，
    // 否则前进/后退恢复后自动采集、列表徽标/工具条全灭直到整页刷新。
    const startAll = () => {
      if (toolbarDestroyed) {
        toolbar = mountFloatingBar(toolbarHandlers);
        toolbarDestroyed = false;
      }
      startWatchRules();
      startObserver();
      startRouteWatching();
      document.addEventListener('click', onDocumentClick, true);
      document.addEventListener('visibilitychange', onVisibilityChange);
      void refreshContext(false);
      scheduleScan(120);
    };
    let toolbarDestroyed = false;
    const disposeAll = () => {
      disposed = true;
      clearTimeout(scanTimer);
      clearTimeout(tipTimer);
      clearInterval(routeTimer);
      window.removeEventListener('popstate', onRouteMaybeChanged);
      window.removeEventListener('hashchange', onRouteMaybeChanged);
      observer?.disconnect();
      observer = null;
      unwatchRules();
      unwatchRules = () => {};
      document.removeEventListener('click', onDocumentClick, true);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      toolbar.destroy();
      toolbarDestroyed = true;
    };

    // 首次启动（上面定义时已直接执行的初始加载之外）：补齐规则监听与观察者，并挂路由监听
    startWatchRules();
    startObserver();
    startRouteWatching();
    window.addEventListener('pagehide', disposeAll);
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      disposed = false;
      startAll();
    });
  },
});

function cleanText(raw: string): string {
  return raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function isOwnNode(node: Node): boolean {
  if (!(node instanceof Element)) {
    return Boolean(node.parentElement?.closest(`.${BAR_CLASS}, #${HOST_ID}, #${STYLE_ID}`));
  }
  return (
    node.id === HOST_ID ||
    node.id === STYLE_ID ||
    node.classList.contains(BAR_CLASS) ||
    Boolean(node.closest(`.${BAR_CLASS}, #${HOST_ID}`))
  );
}

function hasExternalMutations(mutations: MutationRecord[]): boolean {
  for (const m of mutations) {
    if (isOwnNode(m.target)) continue;
    if (m.type === 'characterData') return true;
    for (const node of m.addedNodes) {
      if (!isOwnNode(node)) return true;
    }
    for (const node of m.removedNodes) {
      if (!isOwnNode(node)) return true;
    }
  }
  return false;
}

function distinctJobLinkCount(el: Element): number {
  const adapter = currentListAdapter();
  const links = el.querySelectorAll<HTMLAnchorElement>(adapter.linkSelector);
  const ids = new Set<string>();
  for (const link of links) {
    const href = link.getAttribute('href') || link.href || '';
    if (!href || !isJobCardLink(href)) continue;
    ids.add(jobId(href));
    if (ids.size > 1) return ids.size;
  }
  return ids.size;
}

function looksLikeSingleJobCard(el: HTMLElement): boolean {
  if (el.id === HOST_ID || el.closest(`#${HOST_ID}`)) return false;
  if (distinctJobLinkCount(el) > 1) return false;

  const adapter = currentListAdapter();
  const hasJobLink = Boolean(el.querySelector(adapter.linkSelector));
  const hasJobTitle = Boolean(el.querySelector(adapter.title.join(',')));
  const hasSalary = Boolean(el.querySelector(adapter.salary.join(',')));
  return hasJobLink || (hasJobTitle && hasSalary);
}

function findJobCards(): HTMLElement[] {
  const adapter = currentListAdapter();
  const candidates: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  for (const selector of adapter.cardSelectors) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (seen.has(el) || !looksLikeSingleJobCard(el)) continue;
      seen.add(el);
      candidates.push(el);
    }
  }

  if (candidates.length === 0) {
    for (const el of document.querySelectorAll<HTMLElement>(adapter.fallbackCardSelector)) {
      if (seen.has(el)) continue;
      const cls = typeof el.className === 'string' ? el.className : '';
      if (NOISE_CARD_CLASS_RE.test(cls)) continue;
      if (!looksLikeSingleJobCard(el)) continue;
      seen.add(el);
      candidates.push(el);
    }
  }

  // 若外层 <li> 仅包裹单一卡片，则优先操作外层 <li>，避免隐藏后留下空白占位
  const normalized = candidates.map((el) => {
    const parentLi = el.closest<HTMLElement>('li');
    if (parentLi && parentLi !== el && looksLikeSingleJobCard(parentLi)) {
      return parentLi;
    }
    return el;
  });

  const unique = Array.from(new Set(normalized));
  return unique.filter((el) => !unique.some((other) => other !== el && other.contains(el)));
}

function pickCardText(card: HTMLElement, selectors: string[]): string {
  for (const selector of selectors) {
    const nodes = card.querySelectorAll<HTMLElement>(selector);
    for (const node of nodes) {
      if (node.closest(`.${BAR_CLASS}`)) continue;
      const text = cleanText(node.textContent || '');
      if (text) return text;
    }
  }
  return '';
}

function pickCardTags(card: HTMLElement): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const adapter = currentListAdapter();
  for (const selector of adapter.tags) {
    const nodes = card.querySelectorAll<HTMLElement>(selector);
    for (const node of nodes) {
      if (node.closest(`.${BAR_CLASS}`)) continue;
      const text = cleanText(node.textContent || '');
      if (!text || text.length > 40 || seen.has(text)) continue;
      seen.add(text);
      tags.push(text);
    }
  }
  return tags;
}

function pickSalaryByText(card: HTMLElement): string {
  for (const el of card.querySelectorAll<HTMLElement>('span, div, p, strong, b')) {
    if (el.closest(`.${BAR_CLASS}`)) continue;
    // 只看叶子节点，避免把整张卡片的文本当成薪资
    if (el.querySelector('span, div, p')) continue;
    const salary = salaryFromText(el.textContent || '');
    if (salary) return salary;
  }
  return '';
}

function extractHrActive(card: HTMLElement): string {
  const selectors = currentListAdapter().hrActive;
  for (const selector of selectors.slice(0, 5)) {
    const el = card.querySelector<HTMLElement>(selector);
    if (!el || el.closest(`.${BAR_CLASS}`)) continue;
    const text = cleanText(el.textContent || '');
    if (text) return text;
  }

  for (const selector of selectors.slice(5)) {
    const el = card.querySelector<HTMLElement>(selector);
    if (!el || el.closest(`.${BAR_CLASS}`)) continue;
    const text = cleanText(el.textContent || '');
    const match = ACTIVE_PHRASE_RE.exec(text);
    if (match?.[0]) return match[0];
  }

  const cloneText = Array.from(card.childNodes)
    .filter((n) => !isOwnNode(n))
    .map((n) => n.textContent || '')
    .join(' ');
  const fallbackMatch = ACTIVE_PHRASE_RE.exec(cleanText(cloneText));
  return fallbackMatch?.[0] ?? '';
}

function extractCard(card: HTMLElement) {
  const adapter = currentListAdapter();
  return {
    id: cardJobId(card, adapter),
    title: pickCardText(card, adapter.title),
    company: pickCardText(card, adapter.company),
    salary: pickCardText(card, adapter.salary) || pickSalaryByText(card),
    hrActive: extractHrActive(card),
    tags: pickCardTags(card),
  };
}

function lookupViewed(
  viewedJobs: Record<string, ViewedJobSummary>,
  id: string,
): ViewedJobSummary | null {
  if (!id) return null;
  const direct = viewedJobs[id];
  if (direct) return direct;
  if (!id.endsWith('.html')) {
    const withHtml = viewedJobs[`${id}.html`];
    if (withHtml) return withHtml;
  } else {
    const bare = viewedJobs[id.slice(0, -5)];
    if (bare) return bare;
  }
  return null;
}

function decorationIntact(
  card: HTMLElement,
  flags: { hidden: boolean; flagged: boolean; viewed: boolean },
  needsBar: boolean,
): boolean {
  return (
    card.classList.contains(CLASS_HIDDEN) === flags.hidden &&
    card.classList.contains(CLASS_FLAGGED_DIM) === flags.flagged &&
    card.classList.contains(CLASS_VIEWED_DIM) === flags.viewed &&
    (!needsBar || Boolean(card.querySelector(`:scope > .${BAR_CLASS}`)))
  );
}

function applyCardDecoration(
  card: HTMLElement,
  opts: {
    source: JobSource;
    viewed: ViewedJobSummary | null;
    reasons: string[];
    flagged: boolean;
    dimViewed: boolean;
    hidden: boolean;
  },
) {
  const sig = JSON.stringify([
    opts.source,
    opts.viewed?.visits ?? 0,
    opts.reasons,
    opts.flagged,
    opts.dimViewed,
    opts.hidden,
  ]);
  const hiddenClass = opts.hidden;
  const flaggedClass = !opts.hidden && opts.flagged;
  const viewedClass = !opts.hidden && !opts.flagged && Boolean(opts.viewed) && opts.dimViewed;
  // 来源角标始终显示：同一页面上区分三站岗位全靠它
  const needsBar = true;

  // 页面重渲染可能把我们注入的节点与 class 抹掉，而 data-jobdesk-lf-sig 还留在
  // 这个 li 上。只看签名会永久短路，徐标/灰显/隐藏再也回不来。
  const intact = decorationIntact(
    card,
    { hidden: hiddenClass, flagged: flaggedClass, viewed: viewedClass },
    needsBar,
  );

  if (card.dataset.jobdeskLfSig === sig && intact) return;
  card.dataset.jobdeskLfSig = sig;

  card.classList.toggle(CLASS_HIDDEN, hiddenClass);
  card.classList.toggle(CLASS_FLAGGED_DIM, flaggedClass);
  card.classList.toggle(CLASS_VIEWED_DIM, viewedClass);

  let bar = card.querySelector<HTMLElement>(`:scope > .${BAR_CLASS}`);

  if (!needsBar) {
    bar?.remove();
    return;
  }

  if (!bar) {
    bar = document.createElement('div');
    bar.className = BAR_CLASS;
    card.prepend(bar);
  }

  bar.replaceChildren();

  bar.appendChild(sourceBadge(opts.source));

  if (opts.viewed) {
    const badge = document.createElement('span');
    badge.className = 'jobdesk-lf-badge jobdesk-lf-badge-viewed';
    badge.textContent = `已看 ${opts.viewed.visits} 次`;
    bar.appendChild(badge);
  }

  for (const reason of opts.reasons) {
    const badge = document.createElement('span');
    badge.className = 'jobdesk-lf-badge jobdesk-lf-badge-flag';
    badge.textContent = reason;
    bar.appendChild(badge);
  }
}

/** 来源角标：BOSS / 猎聘 / 智联，颜色取各站品牌色 */
function sourceBadge(source: JobSource): HTMLElement {
  const meta = JOB_SOURCES[source];
  const badge = document.createElement('span');
  badge.className = `jobdesk-lf-badge jobdesk-lf-badge-source jobdesk-lf-source-${source}`;
  badge.textContent = meta.short;
  badge.title = `来源：${meta.label}`;
  badge.style.color = meta.color;
  badge.style.background = tintColor(meta.color, 0.12);
  badge.style.border = `1px solid ${tintColor(meta.color, 0.3)}`;
  return badge;
}

function ensurePageStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .${CLASS_HIDDEN} {
      display: none !important;
    }
    .${CLASS_VIEWED_DIM} {
      opacity: 0.68 !important;
      transition: opacity 0.16s ease !important;
    }
    .${CLASS_VIEWED_DIM}:hover {
      opacity: 1 !important;
    }
    .${CLASS_FLAGGED_DIM} {
      opacity: 0.5 !important;
      filter: grayscale(0.35);
      transition: opacity 0.16s ease, filter 0.16s ease !important;
    }
    .${CLASS_FLAGGED_DIM}:hover {
      opacity: 0.92 !important;
      filter: grayscale(0.05);
    }
    .${BAR_CLASS} {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      width: 100%;
      padding: 8px 14px 4px;
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 12px;
      line-height: 1.35;
      pointer-events: auto;
    }
    .${BAR_CLASS} .jobdesk-lf-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 11.5px;
      font-weight: 500;
      line-height: 1.4;
      white-space: nowrap;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .${BAR_CLASS} .jobdesk-lf-badge-viewed {
      background: rgba(13, 148, 136, 0.11);
      color: #0f766e;
      border: 1px solid rgba(13, 148, 136, 0.28);
    }
    .${BAR_CLASS} .jobdesk-lf-badge-flag {
      background: rgba(220, 38, 38, 0.1);
      color: #dc2626;
      border: 1px solid rgba(220, 38, 38, 0.28);
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

interface FloatingBarHandlers {
  onToggleHideFlagged: () => void;
  onToggleHideViewed: () => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
  onToggleCollapse: () => void;
}

function mountFloatingBar(handlers: FloatingBarHandlers) {
  document.getElementById(HOST_ID)?.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position: fixed; right: 20px; bottom: 20px; z-index: 2147483000;';
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      color: #14171f;
    }
    * {
      box-sizing: border-box;
    }
    .panel {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 288px;
      max-width: 360px;
      padding: 11px 13px;
      border-radius: 14px;
      background: rgba(255, 255, 255, 0.96);
      border: 1px solid rgba(15, 23, 42, 0.1);
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 13px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.96);
      border: 1px solid rgba(15, 23, 42, 0.12);
      box-shadow: 0 8px 22px rgba(15, 23, 42, 0.14);
      cursor: pointer;
      color: #14171f;
      font-size: 12.5px;
      font-weight: 500;
      transition: transform 0.15s ease, box-shadow 0.15s ease;
    }
    .pill:hover {
      transform: translateY(-1px);
      box-shadow: 0 10px 26px rgba(15, 23, 42, 0.18);
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .title-wrap {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #0d9488;
      flex-shrink: 0;
    }
    .dot.paused {
      background: #9ca3af;
    }
    .stats {
      font-size: 12.5px;
      font-weight: 600;
      color: #14171f;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .tag-muted {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 999px;
      background: #f3f4f6;
      color: #6b7280;
      white-space: nowrap;
    }
    .collapse-btn {
      width: 24px;
      height: 24px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: #6b7280;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      line-height: 1;
      flex-shrink: 0;
    }
    .collapse-btn:hover {
      background: #f3f4f6;
      color: #14171f;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      height: 28px;
      padding: 0 10px;
      border-radius: 8px;
      border: 1px solid #e5e7eb;
      background: #f9fafb;
      color: #374151;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.14s ease;
    }
    .btn:hover {
      background: #f3f4f6;
      border-color: #d1d5db;
    }
    .btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .btn.active-danger {
      background: #fef2f2;
      border-color: rgba(220, 38, 38, 0.35);
      color: #dc2626;
    }
    .btn.active-teal {
      background: #f0fdfa;
      border-color: rgba(13, 148, 136, 0.38);
      color: #0f766e;
    }
    .footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 2px;
      border-top: 1px solid rgba(15, 23, 42, 0.06);
      font-size: 11.5px;
      color: #6b7280;
    }
    .tip {
      color: #0f766e;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .link-btn {
      border: none;
      background: transparent;
      color: #0d9488;
      font-size: 11.5px;
      font-weight: 500;
      padding: 0;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .link-btn:hover {
      text-decoration: underline;
    }
  `;

  const root = document.createElement('div');
  shadow.appendChild(style);
  shadow.appendChild(root);
  document.body.appendChild(host);

  // 签名未变跳过整树重建：按钮按下期间被替掉节点会导致这次点击丢失（pointerup 找不到原按钮）
  let lastSignature = '';
  function render(state: FilterState) {
    const { total, viewed, flagged, hidden } = state.stats;
    const signature = [
      state.listActive,
      state.collapsed,
      state.rules.enabled,
      state.online,
      state.hideFlagged,
      state.hideViewed,
      state.refreshing,
      state.refreshTip,
      total,
      viewed,
      flagged,
      hidden,
    ].join('|');
    if (signature === lastSignature) return;
    lastSignature = signature;
    root.replaceChildren();
    // 非列表页（SPA 已离开）时工具条整体隐藏
    if (!state.listActive) return;

    if (state.collapsed) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'pill';
      pill.title = '展开 JobDesk 排雷控制条';
      pill.addEventListener('click', handlers.onToggleCollapse);

      const dot = document.createElement('span');
      dot.className = state.rules.enabled ? 'dot' : 'dot paused';
      pill.appendChild(dot);

      const label = document.createElement('span');
      label.textContent = `共 ${total} · 已看 ${viewed} · 排雷 ${flagged}`;
      pill.appendChild(label);

      root.appendChild(pill);
      return;
    }

    const panel = document.createElement('div');
    panel.className = 'panel';

    const header = document.createElement('div');
    header.className = 'header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'title-wrap';

    const dot = document.createElement('span');
    dot.className = state.rules.enabled ? 'dot' : 'dot paused';
    titleWrap.appendChild(dot);

    const stats = document.createElement('span');
    stats.className = 'stats';
    stats.textContent = `共 ${total} 岗 · 已看 ${viewed} · 排雷 ${flagged}`;
    titleWrap.appendChild(stats);

    if (!state.rules.enabled) {
      const paused = document.createElement('span');
      paused.className = 'tag-muted';
      paused.textContent = '已停用';
      titleWrap.appendChild(paused);
    } else if (!state.online) {
      const offline = document.createElement('span');
      offline.className = 'tag-muted';
      offline.textContent = '离线';
      titleWrap.appendChild(offline);
    }

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'collapse-btn';
    collapseBtn.title = '折叠控制条';
    collapseBtn.setAttribute('aria-label', '折叠控制条');
    collapseBtn.textContent = '−';
    collapseBtn.addEventListener('click', handlers.onToggleCollapse);

    header.appendChild(titleWrap);
    header.appendChild(collapseBtn);
    panel.appendChild(header);

    const actions = document.createElement('div');
    actions.className = 'actions';

    const hideFlaggedBtn = document.createElement('button');
    hideFlaggedBtn.type = 'button';
    hideFlaggedBtn.className = `btn ${state.hideFlagged ? 'active-danger' : ''}`;
    hideFlaggedBtn.textContent = state.hideFlagged ? `已隐藏排雷 (${flagged})` : '隐藏排雷';
    hideFlaggedBtn.addEventListener('click', handlers.onToggleHideFlagged);

    const hideViewedBtn = document.createElement('button');
    hideViewedBtn.type = 'button';
    hideViewedBtn.className = `btn ${state.hideViewed ? 'active-teal' : ''}`;
    hideViewedBtn.textContent = state.hideViewed ? `已隐藏已看 (${viewed})` : '隐藏已看';
    hideViewedBtn.addEventListener('click', handlers.onToggleHideViewed);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn';
    refreshBtn.disabled = state.refreshing;
    refreshBtn.textContent = state.refreshing ? '刷新中…' : '刷新规则';
    refreshBtn.addEventListener('click', handlers.onRefresh);

    actions.appendChild(hideFlaggedBtn);
    actions.appendChild(hideViewedBtn);
    actions.appendChild(refreshBtn);
    panel.appendChild(actions);

    const footer = document.createElement('div');
    footer.className = 'footer';

    const hint = document.createElement('span');
    if (state.refreshTip) {
      hint.className = 'tip';
      hint.textContent = state.refreshTip;
    } else if (hidden > 0) {
      hint.textContent = `当前已隐藏 ${hidden} 个岗位`;
    } else {
      hint.textContent = '可在扩展设置或桌面端调整规则';
    }

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'link-btn';
    settingsBtn.textContent = '规则设置 →';
    settingsBtn.title = '打开 JobDesk 扩展设置页';
    settingsBtn.addEventListener('click', handlers.onOpenSettings);

    footer.appendChild(hint);
    footer.appendChild(settingsBtn);
    panel.appendChild(footer);

    root.appendChild(panel);
  }

  return {
    render,
    destroy: () => host.remove(),
  };
}
