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

export function extractJobInfo(): JobInfo {
  const description = pick(DESCRIPTION) || sectionByHeading();

  return {
    title: pick(TITLE),
    salary: pick(SALARY),
    company: pick(COMPANY),
    meta: splitMeta(pick(META)),
    tags: pickAll(TAGS).slice(0, 12),
    description,
    url: location.href,
    extractedAt: Date.now(),
  };
}
