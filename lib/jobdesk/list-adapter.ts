import { detectSource, isJobDetailUrl, JOB_SOURCES, type JobSource } from './sources.ts';
import { jobId } from './url.ts';

/**
 * 列表页适配器：三站的卡片结构完全不同，但抽出来的字段是同一组。
 * 选择器顺序即优先级，越靠前越精确；JS 渲染的页面 class 带哈希后缀时靠后面的模糊匹配兜底。
 */
export interface ListAdapter {
  /** 该适配器所属来源；data-* 属性取到的裸 ID 要靠它补来源前缀才能与库里 ID 对上 */
  source?: JobSource;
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
  source: 'boss',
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

// 猎聘列表有两套 class：SSR/SEO 页是 job-card-pc-container / job-title-box，
// 客户端渲染页是 jobCardPcContainer / jobTitleBox（带哈希前缀），两套都要覆盖。
const LIEPIN_LIST: ListAdapter = {
  source: 'liepin',
  cardSelectors: [
    '[class*="job-card-pc-container"]',
    '[class*="jobCardPcContainer"]',
    '.job-card-wrapper',
    'li[class*="job-list-item"]',
    '[class*="job-card-box"]',
  ],
  fallbackCardSelector: '[class*="job-card"], [class*="jobCard"]',
  linkSelector: 'a[href*=".shtml"]',
  title: [
    '[class*="jobTitleBox"] [title]',
    '[class*="job-title-box"] [title]',
    '[class*="job-title-box"] .ellipsis-1',
    '[class*="jobTitleBox"] .ellipsis-1',
    '[class*="job-title-box"]',
    '[class*="jobTitleBox"]',
    '.job-title',
    '.job-name',
    'a[href*=".shtml"]',
  ],
  salary: ['.job-salary', '[class*="job-salary"]', '[class*="jobSalary"]', '[class*="salary"]'],
  company: [
    '.company-name',
    '[class*="company-name"]',
    '[class*="companyName"]',
    '.company-info .name',
    'a[href*="/company/"]',
  ],
  tags: [
    '[class*="job-labels-box"] span',
    '[class*="jobLabelsBox"] span',
    '.job-labels span',
    '.labels span',
    '[class*="job-label"] span',
  ],
  hrActive: [
    '[class*="recruiter-name"]',
    '[class*="recruiterName"]',
    '[class*="recruiter-info"]',
    '.job-card-right-box',
    '[class*="recruit"] [class*="active"]',
    '[class*="online"]',
  ],
  idAttrs: ['data-job-id', 'data-jid'],
};

// 智联新版搜索页 `www.zhaopin.com/jobs/` 的卡片是 .job-card（title-main / salary / company-name /
// skill-tag），且卡片里**没有**详情页链接与 data-* 属性 —— 岗位 ID 只能为空，
// 列表上的来源角标不受影响，但「已看」匹配不到。
const ZHILIAN_LIST: ListAdapter = {
  source: 'zhilian',
  cardSelectors: [
    '.job-card',
    '.joblist-box__item',
    '.positionlist__item',
    '.job-item',
  ],
  fallbackCardSelector: '[class*="joblist-box__item"], [class*="job-item"]',
  linkSelector: 'a[href*="/jobdetail/"]',
  title: [
    '.job-card__title-main',
    '.job-card__title-clamp',
    '[class*="job-card__title"]',
    '.jobinfo__name',
    '[class*="jobinfo__name"]',
    '.job-name',
  ],
  salary: [
    '.job-card__salary',
    '[class*="job-card__salary"]',
    '.jobinfo__salary',
    '[class*="jobinfo__salary"]',
    '[class*="salary"]',
  ],
  company: [
    '.job-card__company-name',
    '[class*="job-card__company-name"]',
    '.companyinfo__name',
    '[class*="companyinfo__name"]',
    '.company-name',
    '[class*="company-name"]',
  ],
  tags: ['.job-card__skill-tag', '[class*="skill-tag"]', '.jobinfo__other-info-item', '.tag-list span'],
  hrActive: [
    '.job-card__location',
    '[class*="job-card__active"]',
    '[class*="active"]',
    '[class*="online"]',
    '.jobinfo__other-info',
  ],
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

function namespacedId(value: string, adapter: ListAdapter): string {
  const trimmed = value.trim();
  if (!trimmed || !adapter.source || adapter.source === 'boss') return trimmed;
  const prefix = `${adapter.source}-`;
  return trimmed.startsWith(prefix) ? trimmed : `${prefix}${trimmed}`;
}

/** 从卡片里的详情链接取岗位 ID；取不到再看 data-* 属性 */
export function cardJobId(card: HTMLElement, adapter: ListAdapter): string {
  // 卡片里可能混着公司页链接：遍历全部候选链接，取第一个真正指向岗位详情的
  for (const link of Array.from(card.querySelectorAll<HTMLAnchorElement>(adapter.linkSelector))) {
    const href = absoluteUrl(link.getAttribute('href') || link.href || '');
    if (!href || !isJobCardLink(href)) continue;
    const id = jobId(href);
    if (id && id !== href) return id;
  }
  for (const attr of adapter.idAttrs) {
    const value =
      card.getAttribute(attr) || card.querySelector<HTMLElement>(`[${attr}]`)?.getAttribute(attr) || '';
    // data-* 里是裸 ID（如智联 CC123、猎聘纯数字），库里存的是带来源前缀的，不补前缀「已看」永远匹配不到
    if (value.trim()) return namespacedId(value, adapter);
  }
  return '';
}
/** 卡片链接是否指向岗位详情（有的站列表里混着公司页、专题页链接）。
 *  统一走 sources 的判定（hostname + pathname）：此前 BOSS 分支是全网子串匹配、
 *  猎聘只要求串里出现域名，站外推广链接会被抽成无前缀 ID 污染「已看」匹配。 */
export function isJobCardLink(href: string): boolean {
  if (!href) return false;
  // 相对路径（尚未补全成绝对 URL 的调用方）：宿主不可知，只认带明确详情形态的路径
  if (href.startsWith('/')) {
    const path = href.split(/[?#]/)[0] ?? '';
    return (
      /^\/job_detail\/[^/]+\/?$/i.test(path) ||
      /^\/(?:job|a)\/[^/]+\.(?:shtml|html?)\/?$/i.test(path) ||
      /^\/jobdetail\/[^/]+\.html?\/?$/i.test(path) ||
      /^\/[A-Za-z0-9]+\.html?\/?$/i.test(path)
    );
  }
  return isJobDetailUrl(href);
}

/** 猎聘等站的薪资没有稳定 class（只有哈希名），按文本形态兜底 */
const SALARY_TEXT_RE =
  /[\d,]+(?:\.\d+)?\s*[-~—–至]\s*[\d,]+(?:\.\d+)?\s*(?:[kK千万](?:·\d+薪)?|元(?:\s*\/\s*月)?)|[\d,]+(?:\.\d+)?\s*[kK万千](?:·\d+薪)?|[\d,]{4,}\s*元(?:\s*\/\s*月)?/;

const SALARY_NOISE_RE = /已读|刚刚|在线|活跃|\d+\s*(?:分钟|小时|天|日)前/;

/** 从卡片的叶子文本里找薪资形态的串；只看短文本，避免把整卡文本当成薪资 */
export function salaryFromText(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 24 || SALARY_NOISE_RE.test(cleaned)) return '';
  return SALARY_TEXT_RE.exec(cleaned)?.[0] ?? '';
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
