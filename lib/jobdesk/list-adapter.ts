import { detectSource, JOB_SOURCES, type JobSource } from './sources.ts';
import { jobId } from './url.ts';

/**
 * 列表页适配器：三站的卡片结构完全不同，但抽出来的字段是同一组。
 * 选择器顺序即优先级，越靠前越精确；JS 渲染的页面 class 带哈希后缀时靠后面的模糊匹配兜底。
 */
export interface ListAdapter {
  cardSelectors: string[];
  fallbackCardSelector: string;
  /** 卡片里指向岗位详情页的链接 */
  linkSelector: string;
  title: string[];
  salary: string[];
  company: string[];
  tags: string[];
  /** 展示「HR 活跃度」的节点；后几项只用于在文本里搜活跃短语 */
  hrActive: string[];
  /** 部分站点把岗位 ID 直接写进 data-* 属性 */
  idAttrs: string[];
}

const BOSS_LIST: ListAdapter = {
  cardSelectors: [
    'li.job-card-wrapper',
    '.job-card-wrapper',
    'li.job-card-box',
    '.job-card-box',
    'li[ka*="search_list"]',
    'li[ka*="job_list"]',
  ],
  fallbackCardSelector: '[class*="job-card"]',
  linkSelector: 'a[href*="/job_detail/"]',
  title: ['.job-name', '.job-title .job-name', '[class*="job-name"]', '[class*="job-title"]', 'a[href*="/job_detail/"]'],
  salary: ['.salary', '.job-salary', '[class*="salary"]'],
  company: ['.company-name a', '.company-name', 'a[href*="/gongsi/"]', '[class*="company-name"]', '.company-info a'],
  tags: [
    '.tag-list li',
    '.tag-list span',
    '.job-tag-list li',
    '[class*="tag-list"] li',
    '[class*="tag-list"] span',
    '.info-desc',
  ],
  hrActive: [
    '.boss-online-tag',
    '.boss-active-time',
    '.active-time',
    '[class*="active-time"]',
    '[class*="online-tag"]',
    '.info-public',
    '.boss-info',
    '.job-card-footer',
  ],
  idAttrs: ['data-jid', 'data-encrypt-id'],
};

const LIEPIN_LIST: ListAdapter = {
  cardSelectors: [
    'div.job-card-box',
    'li.job-card-box',
    '.job-card-wrapper',
    '.job-card-pc-container',
    'li[class*="job-list-item"]',
  ],
  fallbackCardSelector: '[class*="job-card"]',
  linkSelector: 'a[href*=".shtml"]',
  title: ['.job-title-box .job-title', '.job-title', '.job-name', '.job-title-box a', 'a[href*=".shtml"]'],
  salary: ['.job-salary', '.salary', '[class*="job-salary"]'],
  company: ['.company-name', '.company-name a', '.company-info .name', '[class*="company-name"]', 'a[href*="/company/"]'],
  tags: ['.job-labels-box span', '.job-labels span', '.tag-list span', '[class*="job-label"] span', '.labels span'],
  hrActive: [
    '[class*="recruit"] [class*="active"]',
    '[class*="recruiter"]',
    '.job-card-right',
    '[class*="online"]',
    '.job-card-footer',
  ],
  idAttrs: ['data-job-id', 'data-jid'],
};

const ZHILIAN_LIST: ListAdapter = {
  cardSelectors: [
    '.joblist-box__item',
    'div.joblist-box__item',
    '.positionlist__item',
    '.job-item',
    'li[class*="joblist-box__item"]',
  ],
  fallbackCardSelector: '[class*="joblist-box__item"], [class*="job-item"]',
  linkSelector: 'a[href*="/jobdetail/"], a[href*=".htm"]',
  title: ['.jobinfo__name', '[class*="jobinfo__name"]', '.job-title', '.job-name', 'a[href*="/jobdetail/"]'],
  salary: ['.jobinfo__salary', '[class*="jobinfo__salary"]', '[class*="salary"]'],
  company: ['.companyinfo__name', '[class*="companyinfo__name"]', '.company-name', '[class*="company-name"]'],
  tags: [
    '.jobinfo__other-info-item',
    '[class*="other-info-item"]',
    '.jobinfo__tag',
    '.tag-list span',
    '[class*="other-info"] span',
  ],
  hrActive: ['[class*="active"]', '[class*="online"]', '.jobinfo__other-info', '.job-item__footer'],
  idAttrs: ['data-number', 'data-job-id', 'data-jid'],
};

const LIST_ADAPTERS: Record<JobSource, ListAdapter> = {
  boss: BOSS_LIST,
  liepin: LIEPIN_LIST,
  zhilian: ZHILIAN_LIST,
};

export function listAdapter(source?: string | null): ListAdapter {
  const resolved = detectSource(source ?? '') ?? 'boss';
  return LIST_ADAPTERS[resolved];
}

export function sourceOf(url: string): JobSource {
  return detectSource(url) ?? 'boss';
}

export { JOB_SOURCES };

/** 列表里的链接可能是相对路径，先补全再取 ID */
export function absoluteUrl(href: string): string {
  if (!href) return '';
  try {
    return new URL(href, typeof location === 'undefined' ? 'https://localhost/' : location.href).href;
  } catch {
    return href;
  }
}

/** 从卡片里的详情链接取岗位 ID；取不到再看 data-* 属性 */
export function cardJobId(card: HTMLElement, adapter: ListAdapter): string {
  const link = card.querySelector<HTMLAnchorElement>(adapter.linkSelector);
  const href = absoluteUrl(link?.getAttribute('href') || link?.href || '');
  if (href && isJobCardLink(href)) {
    const id = jobId(href);
    if (id && id !== href) return id;
  }
  for (const attr of adapter.idAttrs) {
    const value =
      card.getAttribute(attr) || card.querySelector<HTMLElement>(`[${attr}]`)?.getAttribute(attr) || '';
    if (value.trim()) return value.trim();
  }
  return href ? jobId(href) : '';
}
/** 卡片链接是否指向岗位详情（有的站列表里混着公司页、专题页链接） */
export function isJobCardLink(href: string): boolean {
  if (!href) return false;
  if (/\/job_detail\//.test(href)) return true;
  if (/\.shtml(?:[?#]|$)/.test(href) && /liepin\.com/i.test(href)) return true;
  return /\/jobdetail\/[^/?#]+\.htm|^https?:\/\/jobs\.zhaopin\.com\/[A-Za-z0-9]+\.htm/i.test(href);
}

let cachedHref = '';
let cachedAdapter: ListAdapter = BOSS_LIST;

/** 当前页面的列表适配器（同一页面反复扫描时不必重启来源判定） */
export function currentListAdapter(): ListAdapter {
  const href = typeof location === 'undefined' ? '' : location.href;
  if (href !== cachedHref) {
    cachedHref = href;
    cachedAdapter = listAdapter(href);
  }
  return cachedAdapter;
}
