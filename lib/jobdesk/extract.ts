import { detectSource, normalizeJobSource, type JobSource } from './sources.ts';

export interface JobInfo {
  /** 岗位来源：BOSS / 猎聘 / 智联 */
  source: JobSource;
  title: string;
  /** 薪资，如 "20-35K·14薪" */
  salary: string;
  company: string;
  /** 城市 / 经验 / 学历 等短标签 */
  meta: string[];
  /** 福利标签 */
  tags: string[];
  description: string;
  url: string;
  extractedAt: number;
}

const clean = (raw: string) =>
  raw
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** 节点可见文本：浏览器里 innerText 能区分 display:none（为空），此时不能退回 textContent，
 *  否则隐藏节点会把不可见文本当成可见字段采出来；测试环境（linkedom）没有 innerText 才用 textContent。 */
function nodeText(el: HTMLElement): string {
  const anyEl = el as HTMLElement & { innerText?: string };
  if (typeof anyEl.innerText === 'string') return clean(anyEl.innerText);
  return clean(el.textContent || '');
}

/** 按选择器优先级取第一个可见非空节点：同一选择器的后续节点也要看，
 *  此前只看首节点，首个为空（如骨架占位）时整个选择器被跳过、误落到后面的泛化选择器（推荐区薪资等）。 */
function pick(selectors: string[], root: ParentNode = document): string {
  for (const selector of selectors) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
      const text = nodeText(el);
      if (text) return text;
    }
  }
  return '';
}

/** 收集全部选择器的命中并去重：meta 常分两组节点（城市在一个选择器、经验/学历在另一个），
 *  首个命中即停会把后半字段整组丢掉（meta 只剩城市）。顺序即优先级，去重保序。 */
function pickAll(selectors: string[], root: ParentNode = document): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const selector of selectors) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
      const text = nodeText(el);
      if (text && !seen.has(text)) {
        seen.add(text);
        items.push(text);
      }
    }
  }
  return items;
}

/** 多个节点拼成一段（详情正文常被拆成若干段落）；只取首个有内容的选择器，避免多组选择器拼出重复正文 */
function pickJoined(selectors: string[], root: ParentNode = document): string {
  for (const selector of selectors) {
    const items = Array.from(root.querySelectorAll<HTMLElement>(selector))
      .map((el) => nodeText(el))
      .filter(Boolean);
    if (items.length) return [...new Set(items)].join('\n\n');
  }
  return '';
}

/** 各站详情页的字段选择器。顺序即优先级，越靠前越精确。 */
interface DetailAdapter {
  title: string[];
  salary: string[];
  company: string[];
  meta: string[];
  tags: string[];
  description: string[];
  /** 需要多节点拼接的正文容器，优先于 description 单节点选择器 */
  descriptionBlocks?: string[];
}

const BOSS: DetailAdapter = {
  title: ['.job-banner .name h1', '.job-banner h1', '.job-primary .name h1', '.job-detail .name h1', '.name h1', 'h1'],
  salary: ['.job-banner .salary', '.job-primary .salary', '.job-banner .info-primary .salary', '.salary'],
  company: [
    '.sider-company .company-name',
    '.job-banner .company-info .company-name',
    '.company-info .company-name',
    '.job-banner .company-info a',
    '.company-info a[href*="/gongsi/"]',
    'a[href*="/gongsi/"]',
  ],
  meta: ['.job-banner .info-primary p', '.job-primary .info-primary p', '.job-detail .info-primary p', '.info-primary p'],
  tags: ['.job-banner .job-tags span', '.job-tags span', '.tag-list li', '.job-tags li'],
  description: ['.job-sec-text', '.job-detail-section .job-sec-text', '.job-detail .text', '.job-sec .text'],
};

// 猎聘同时存在两套 class：SSR/SEO 页是 job-title-box 这类连字符命名，
// 客户端渲染页是带哈希前缀的驼峰命名（_40108ZRrnt jobTitleBox），两套都要覆盖。
const LIEPIN: DetailAdapter = {
  // h1 优先于卡片里的标题：猎聘详情页有 h1，而列表页的 job-title-box 会是第一张卡片的标题
  title: [
    '.job-title-box h1',
    '.job-detail-box h1',
    '.title-box h1',
    '.name-box h1',
    'h1',
    '.job-title-box .ellipsis-1',
    '[class*="jobTitleBox"] .ellipsis-1',
  ],
  salary: ['.job-salary', '[class*="job-salary"]', '[class*="jobSalary"]', '.salary-box .salary', '.job-title-box .salary'],
  company: [
    '.company-name',
    '[class*="company-name"]',
    '[class*="companyName"]',
    '.company-info .company-name',
    '.company-info .name',
    '[class*="company-info"] a',
  ],
  meta: [
    '.job-properties .text',
    '.job-properties span',
    '.job-qualifications span',
    '.job-condition span',
    '.job-dq-box',
    '[class*="job-properties"]',
    '[class*="jobLabelsBox"]',
  ],
  tags: [
    '.job-labels-box span',
    '.job-labels span',
    '[class*="job-labels"] span',
    '[class*="jobLabelsBox"] span',
    '.labels span',
    '.job-tags span',
  ],
  description: ['.job-intro-container', '.job-description', '[class*="job-intro"]', '.job-detail-box'],
  descriptionBlocks: [
    '.job-intro-container .paragraph',
    '.job-intro-container .paragraph-box',
    '.job-description .paragraph',
  ],
};

// 智联新版详情页用 summary-planes__(复数) 与 company-summary__ / describtion-card__；
// 旧版是 summary-plane__ 那一套，保留在后面兜底。
const ZHILIAN: DetailAdapter = {
  title: [
    '.summary-planes__title',
    '.summary-planes__title span',
    '[class*="summary-planes__title"]',
    '.summary-plane__title',
    '.job-summary h1',
    '.job-detail h1',
    'h1',
  ],
  salary: [
    '.summary-planes__salary',
    '[class*="summary-planes__salary"]',
    '.summary-plane__salary',
    '[class*="salary"]',
  ],
  company: [
    '.company-summary__name',
    '.company-summary__name-link',
    '[class*="company-summary__name"]',
    '.company-info__title',
    '.company-title',
    '[class*="company-name"]',
  ],
  meta: [
    '.summary-planes__info li',
    '[class*="summary-planes__info"] li',
    '.summary-plane__info li',
    '[class*="summary-plane__info"] li',
    '.job-requirements span',
  ],
  tags: [
    '.describtion-card__skills-item',
    '.welfare__item',
    '.tag-all__item',
    '[class*="welfare"] span',
    '[class*="skill-tag"]',
  ],
  description: [
    '.describtion-card__content-wrap',
    '.describtion__detail-content',
    '[class*="describtion-card"]',
    '.describtion',
    '[class*="describtion"]',
    '[class*="job-description"]',
  ],
  descriptionBlocks: [
    '.describtion-card__content-wrap .paragraph',
    '.describtion__detail-content .paragraph',
  ],
};

const ADAPTERS: Record<JobSource, DetailAdapter> = {
  boss: BOSS,
  liepin: LIEPIN,
  zhilian: ZHILIAN,
};

function detailAdapter(source: JobSource): DetailAdapter {
  return ADAPTERS[source];
}

function sectionByHeading(): string {
  const headings = Array.from(document.querySelectorAll<HTMLElement>('h2, h3, h4, .job-sec-title, .title'));
  for (const heading of headings) {
    if (!/职位描述|岗位描述|工作职责|岗位职责|任职要求|职位要求/.test(clean(heading.textContent || ''))) continue;
    const sibling = heading.nextElementSibling as HTMLElement | null;
    const fromParent = heading.parentElement?.querySelector<HTMLElement>('.job-sec-text, .text, .paragraph') ?? null;
    for (const node of [fromParent, sibling]) {
      const text = node ? nodeText(node) : '';
      if (text.length > 20) return text;
    }
  }
  return '';
}

function splitMeta(text: string): string[] {
  if (!text) return [];
  return [
    ...new Set(
      text
        .split(/[\s|、]+/)
        // 猎聘把城市包在【】里，括号单独成项没有意义
        .map((s) => s.replace(/^[【\[(（]+|[】\])）]+$/g, '').trim())
        .filter((s) => s && !/^[【】\[\]()（）·]+$/.test(s)),
    ),
  ];
}

/** meta 常被拆成多个节点（猎聘的 .text、智联的 li），要把首个命中选择器的所有节点拼起来 */
function pickMeta(selectors: string[]): string[] {
  return splitMeta(pickAll(selectors).join(' '));
}

/** 噪声类名按 token 边界匹配（拆连字符并切驼峰）：此前用子串匹配，
 *  `photoWrap` 里的 p**hot**o、`job-description-list` 里的 list 会被误杀，正文兜底直接落空。 */
const NOISE_TOKENS = new Set([
  'nav',
  'header',
  'footer',
  'menu',
  'sidebar',
  'recommend',
  'hot',
  'banner',
  'breadcrumb',
  'dialog',
  'modal',
  'chat',
  'login',
  'captcha',
]);

function isNoiseClass(className: string): boolean {
  const tokens = className
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
  return tokens.some((token) => NOISE_TOKENS.has(token));
}

function largestTextBlock(): string {
  let best = '';
  let bestScore = -Infinity;

  for (const el of document.querySelectorAll<HTMLElement>('div, section, article')) {
    if (typeof el.className === 'string' && isNoiseClass(el.className)) continue;

    // 先用无重排开销的 textContent 粗筛，避免对整页每个容器触发 innerText 同步布局
    const rawLen = el.textContent?.length ?? 0;
    if (rawLen < 200 || rawLen > 24_000) continue;

    const text = clean(el.innerText || '');
    if (text.length < 200 || text.length > 15_000) continue;

    const hasKeyword = /任职要求|岗位职责|工作职责|职位描述|任职资格|职位要求/.test(text);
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

/** schema.org JobPosting 结构化数据：猎聘等站点会写进 <script type="application/ld+json"> */
interface JsonLdJob {
  title?: string;
  description?: string;
  company?: string;
  salary?: string;
  meta: string[];
}

/** null 原型表：普通对象上 `&constructor;` 会命中继承来的 Object 构造函数，把函数字符串写进描述 */
const HTML_ENTITIES: Record<string, string> = Object.assign(Object.create(null), {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  hellip: '…',
  middot: '·',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  bull: '•',
  times: '×',
});

function safeFromCodePoint(code: number): string {
  // 页面内容可控：&#x110000; 这类越界实体会让 String.fromCodePoint 抛 RangeError 并中断整条抽取链
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\uFFFD';
  return String.fromCodePoint(code);
}

/** 只做文本化：JSON-LD 的 description 是一段 HTML，不能塞进 innerHTML */
function textFromHTML(html: string): string {
  const withBreaks = html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(?:p|li|div|h[1-6]|tr|section)\s*>/gi, '\n');
  const stripped = withBreaks.replace(/<[^>]*>/g, ' ');
  const decoded = stripped
    .replace(/&#(\d+);/g, (_, code: string) => safeFromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => safeFromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (entity, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? entity);
  return clean(decoded);
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? clean(value) : '';
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function jsonLdMeta(record: Record<string, unknown>): string[] {
  const place = record.jobLocation;
  const address = asObject(asObject(Array.isArray(place) ? place[0] : place)?.address);
  const region = [asString(address?.addressRegion), asString(address?.addressLocality), asString(address?.streetAddress)]
    .filter(Boolean)
    .join('·');

  const meta: string[] = [];
  if (region) meta.push(region);

  const experience = record.experienceRequirements;
  const months = asNumber(asObject(experience)?.monthsOfExperience);
  if (typeof experience === 'string') meta.push(clean(experience));
  else if (months !== null) meta.push(`${Math.round(months / 12)} 年经验`);

  const edu = record.educationRequirements;
  const credential = asString(asObject(edu)?.credentialCategory);
  if (typeof edu === 'string') meta.push(clean(edu));
  else if (credential) meta.push(credential);

  return meta;
}

/** 数字字符串也算金额（schema.org 里 value/minValue 经常写成数字或数字串） */
function asAmount(value: unknown): number | null {
  const num = asNumber(value);
  if (num !== null) return num;
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) return Number(value.trim());
  return null;
}

function formatK(valueK: number): string {
  return `${Math.round(valueK * 10) / 10}K`;
}

/** 薪资折算成带单位的 K 串：年薪除以 12；无 unitCode 时只有千位以上的元金额能确定量级，
 *  小数字直接弃用——输出裸串如 "300000-500000" 界面读不懂、筛选也永远解析不了。 */
function jsonLdSalary(record: Record<string, unknown>): string {
  const baseSalary = asObject(record.baseSalary);
  const salaryValue = asObject(baseSalary?.value);
  if (!salaryValue) return asString(baseSalary?.value);

  const unitCode = (asString(salaryValue.unitCode) || asString(baseSalary?.unitCode)).toUpperCase();
  const toK = (amount: number): string | null => {
    if (unitCode === 'YEAR') return formatK(amount / 12 / 1000);
    if (unitCode === 'MON' || unitCode === 'MONTH') return formatK(amount / 1000);
    // 无单位标注：>=1000 按元/月处理；更小无法确定量级，弃用而不是输出裸数
    return amount >= 1000 ? formatK(amount / 1000) : null;
  };

  const min = asAmount(salaryValue.minValue);
  const max = asAmount(salaryValue.maxValue);
  if (min !== null && max !== null) {
    const lo = toK(min);
    const hi = toK(max);
    return lo && hi ? (lo === hi ? lo : `${lo}-${hi}`) : '';
  }

  const singleText = asString(salaryValue.value);
  const single = asAmount(salaryValue.value);
  if (single !== null) return toK(single) ?? '';
  return singleText;
}

function jsonLdRecord(record: Record<string, unknown>): JsonLdJob {
  const org = record.hiringOrganization;
  return {
    title: asString(record.title),
    description: typeof record.description === 'string' ? textFromHTML(record.description) : '',
    company: typeof org === 'string' ? clean(org) : asString(asObject(org)?.name),
    salary: clean(jsonLdSalary(record)),
    meta: jsonLdMeta(record),
  };
}

/** 递归收集候选记录：顶层数组、@graph、嵌套对象里的数组都要能找到 JobPosting，
 *  此前只看顶层，{"@graph":[{JobPosting}]} 形态完全取不到。深度与总数封顶防畸形结构空转。 */
function collectJsonLdRecords(value: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (depth > 6 || out.length > 200) return;
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdRecords(item, out, depth + 1);
    return;
  }
  const record = asObject(value);
  if (!record) return;
  out.push(record);
  const graph = record['@graph'];
  if (Array.isArray(graph)) {
    for (const item of graph) collectJsonLdRecords(item, out, depth + 1);
  }
}

function jsonLdJob(): JsonLdJob | null {
  for (const node of Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]'))) {
    const raw = node.textContent || '';
    if (!raw.includes('JobPosting')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const records: Record<string, unknown>[] = [];
    collectJsonLdRecords(parsed, records);
    for (const record of records) {
      const type = record['@type'];
      if (type !== 'JobPosting' && !(Array.isArray(type) && type.includes('JobPosting'))) continue;
      try {
        return jsonLdRecord(record);
      } catch {
        continue;
      }
    }
  }
  return null;
}

/** 标题兑底：各站 <title> 形如「高级前端工程师招聘-北京-某某公司-BOSS直聘」；
 *  标题以「招聘」开头时（「招聘前端工程师-北京…」）取「招聘」后的第一段，不要整条丢弃。 */
function titleFromDocument(): string {
  const raw = clean(document.title);
  const before = raw.split(/招聘|[_|]/)[0] ?? '';
  if (before.trim()) return clean(before.split(/-/)[0] ?? '');
  const after = raw.split('招聘')[1] ?? '';
  return clean(after.split(/[-_|]/)[0] ?? '');
}

export interface Diagnostics {
  url: string;
  source: JobSource;
  pageTitle: string;
  descriptionLength: number;
  matches: { selector: string; hits: number }[];
  topClasses: { cls: string; count: number }[];
}

export function diagnose(source?: JobSource): Diagnostics {
  const resolved = source ?? currentSource();
  const adapter = detailAdapter(resolved);
  const selectors = [
    ...adapter.title,
    ...adapter.salary,
    ...adapter.company,
    ...adapter.meta,
    ...adapter.tags,
    ...adapter.description,
    ...(adapter.descriptionBlocks ?? []),
  ];
  const counts = new Map<string, number>();

  for (const el of document.querySelectorAll<HTMLElement>('*')) {
    if (typeof el.className !== 'string' || !el.className) continue;
    for (const name of el.className.split(/\s+/)) {
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }

  return {
    url: location.href,
    source: resolved,
    pageTitle: document.title,
    descriptionLength: extractJobInfo(resolved).description.length,
    matches: selectors.map((selector) => ({ selector, hits: document.querySelectorAll(selector).length })),
    topClasses: [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([cls, count]) => ({ cls, count })),
  };
}

function currentSource(): JobSource {
  return detectSource(location.href) ?? 'boss';
}

export function extractJobInfo(source?: JobSource): JobInfo {
  const resolved = normalizeJobSource(source ?? currentSource());
  const adapter = detailAdapter(resolved);
  const structured = jsonLdJob();

  // 结构化数据后置：它有整段正文，但站点 DOM 里的字段更贴合界面（如「·14薪」）
  const description =
    pickJoined(adapter.descriptionBlocks ?? []) ||
    pick(adapter.description) ||
    sectionByHeading() ||
    structured?.description ||
    largestTextBlock();

  const meta = pickMeta(adapter.meta);
  if (meta.length === 0 && structured?.meta.length) meta.push(...structured.meta.map(clean).filter(Boolean));

  return {
    source: resolved,
    title: pick(adapter.title) || structured?.title || titleFromDocument(),
    salary: pick(adapter.salary) || structured?.salary || '',
    company: pick(adapter.company) || structured?.company || '',
    meta,
    tags: pickAll(adapter.tags).slice(0, 12),
    description,
    url: location.href,
    extractedAt: Date.now(),
  };
}
