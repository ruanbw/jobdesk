export interface JobInfo {
  /** 职位名 */
  title: string;
  /** 薪资，如 "20-35K·14薪" */
  salary: string;
  /** 公司名 */
  company: string;
  /** 城市 / 经验 / 学历 等短标签 */
  meta: string[];
  /** 福利标签 */
  tags: string[];
  /** 职位描述全文（含任职要求） */
  description: string;
  url: string;
  extractedAt: number;
}

const clean = (raw: string) =>
  raw
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** 依次尝试候选选择器，返回第一个有文本的 */
function pick(selectors: string[], root: ParentNode = document): string {
  for (const selector of selectors) {
    const el = root.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const text = clean(el.innerText || el.textContent || '');
    if (text) return text;
  }
  return '';
}

/** 依次尝试候选选择器，返回第一组非空且去重后的文本列表 */
function pickAll(selectors: string[], root: ParentNode = document): string[] {
  for (const selector of selectors) {
    const items = Array.from(root.querySelectorAll<HTMLElement>(selector))
      .map((el) => clean(el.innerText || el.textContent || ''))
      .filter(Boolean);
    if (items.length) return [...new Set(items)];
  }
  return [];
}

const TITLE = [
  '.job-banner .name h1',
  '.job-banner h1',
  '.job-primary .name h1',
  '.job-detail .name h1',
  '.name h1',
  'h1',
];

const SALARY = ['.job-banner .salary', '.job-primary .salary', '.job-banner .info-primary .salary', '.salary'];

const COMPANY = [
  '.sider-company .company-name',
  '.job-banner .company-info .company-name',
  '.company-info .company-name',
  '.job-banner .company-info a',
  '.company-info a[href*="/gongsi/"]',
  'a[href*="/gongsi/"]',
];

const META = ['.job-banner .info-primary p', '.job-primary .info-primary p', '.job-detail .info-primary p', '.info-primary p'];

const TAGS = ['.job-banner .job-tags span', '.job-tags span', '.tag-list li', '.job-tags li'];

const DESCRIPTION = [
  '.job-sec-text',
  '.job-detail-section .job-sec-text',
  '.job-detail .text',
  '.job-sec .text',
  '[class*="job-sec"] [class*="text"]',
];

/** 没有命中固定选择器时，按小标题（职位描述 / 岗位职责…）找同级正文 */
function sectionByHeading(): string {
  const headings = Array.from(document.querySelectorAll<HTMLElement>('h2, h3, h4, .job-sec-title, .title'));
  for (const heading of headings) {
    if (!/职位描述|岗位描述|工作职责|岗位职责|任职要求/.test(clean(heading.textContent || ''))) continue;
    const sibling = heading.nextElementSibling as HTMLElement | null;
    const fromParent = heading.parentElement?.querySelector<HTMLElement>('.job-sec-text, .text') ?? null;
    for (const node of [fromParent, sibling]) {
      const text = node ? clean(node.innerText || node.textContent || '') : '';
      if (text.length > 20) return text;
    }
  }
  return '';
}

/** 把 "北京·朝阳区 3-5年 本科" 拆成短标签 */
function splitMeta(text: string): string[] {
  if (!text) return [];
  return [...new Set(text.split(/[\s|、]+/).map((s) => s.trim()).filter(Boolean))];
}

/** 导航/侧栏一类的容器，整页兑底时要排除 */
const NOISE = /nav|header|footer|menu|sidebar|recommend|hot|banner|breadcrumb|dialog|modal|chat|login|captcha|list/i;

/** 兜底：整页里最像正文的一块（优先选更紧凑且含“任职要求/岗位职责”的容器，避免把整页外层套进来） */
function largestTextBlock(): string {
  let best = '';
  let bestScore = -Infinity;

  for (const el of document.querySelectorAll<HTMLElement>('div, section, article')) {
    if (typeof el.className === 'string' && NOISE.test(el.className)) continue;

    // 先用无重排开销的 textContent 粗筛，避免对整页每个容器触发 innerText 同步布局
    const rawLen = el.textContent?.length ?? 0;
    if (rawLen < 200 || rawLen > 24_000) continue;

    const text = clean(el.innerText || '');
    if (text.length < 200 || text.length > 15_000) continue;

    const hasKeyword = /任职要求|岗位职责|工作职责|职位描述|任职资格/.test(text);
    // 偏好 300~5000 字且带岗位关键词的块；超过 6000 字多半是外层页面容器，适当扣分
    const lengthScore = Math.min(text.length, 4000) - Math.max(0, text.length - 6000) * 0.5;
    const score = lengthScore + (hasKeyword ? 1500 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = text;
    }
  }
  return best;
}

/** 标题兑底：BOSS 的 <title> 形如「高级前端工程师招聘-北京-某某公司-BOSS直聘」 */
function titleFromDocument(): string {
  return clean(document.title.split(/招聘|[-_|]/)[0] ?? '');
}

export interface Diagnostics {
  url: string;
  pageTitle: string;
  descriptionLength: number;
  matches: { selector: string; hits: number }[];
  topClasses: { cls: string; count: number }[];
}

/** 选择器命中情况 + 页面上最常用的 class，用来对真实 DOM 调选择器 */
export function diagnose(): Diagnostics {
  const selectors = [...TITLE, ...SALARY, ...COMPANY, ...META, ...TAGS, ...DESCRIPTION];
  const counts = new Map<string, number>();

  for (const el of document.querySelectorAll<HTMLElement>('*')) {
    if (typeof el.className !== 'string' || !el.className) continue;
    for (const name of el.className.split(/\s+/)) {
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }

  return {
    url: location.href,
    pageTitle: document.title,
    descriptionLength: extractJobInfo().description.length,
    matches: selectors.map((selector) => ({ selector, hits: document.querySelectorAll(selector).length })),
    topClasses: [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([cls, count]) => ({ cls, count })),
  };
}

export function extractJobInfo(): JobInfo {
  const description = pick(DESCRIPTION) || sectionByHeading() || largestTextBlock();

  return {
    title: pick(TITLE) || titleFromDocument(),
    salary: pick(SALARY),
    company: pick(COMPANY),
    meta: splitMeta(pick(META)),
    tags: pickAll(TAGS).slice(0, 12),
    description,
    url: location.href,
    extractedAt: Date.now(),
  };
}
