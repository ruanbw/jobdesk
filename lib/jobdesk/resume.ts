import type { Resume, ResumeSection } from '../api.ts';

/** 尾部加边界：`/resumeevil`、`/resume-hacks` 这类路径不是简历页（此前无边界会误判） */
export const RESUME_URL = /^https?:\/\/([a-z0-9-]+\.)*zhipin\.com\/(web\/)?geek\/resume(?:[/?#]|$)/i;

export const isResumeUrl = (url?: string) => (url ? RESUME_URL.test(url) : false);

const SECTIONS = [
  { key: 'expect', label: '求职期望', pattern: /求职期望|期望职位|求职意向/ },
  { key: 'work', label: '工作经历', pattern: /工作经历|工作经验/ },
  { key: 'project', label: '项目经历', pattern: /项目经历|项目经验/ },
  { key: 'education', label: '教育经历', pattern: /教育经历|教育背景/ },
  { key: 'skills', label: '专业技能', pattern: /专业技能|技能特长|技能标签/ },
  { key: 'summary', label: '自我评价', pattern: /自我评价|个人优势|自我介绍/ },
  { key: 'extra', label: '证书 / 荣誉', pattern: /证书|荣誉|奖项/ },
];

const clean = (raw: string) =>
  raw
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const BLOCK_DISPLAY = new Set(['block', 'flex', 'grid', 'list-item', 'table-cell']);

/** 按 DOM 块级结构抽文本：块级元素前后断行，行内元素直接拼接，避免相邻块被拍平成一行 */
function structuredText(root: HTMLElement): string {
  const styles = new WeakMap<Element, CSSStyleDeclaration>();
  const styleOf = (el: Element) => {
    let style = styles.get(el);
    if (!style) styles.set(el, (style = getComputedStyle(el)));
    return style;
  };

  const walk = (node: Node): string => {
    // 文本节点里的换行在浏览器里会折叠成空格，只让块级元素与 br 产生行边界
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/g, ' ');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const el = node as Element;
    const style = styleOf(el);
    // visibility 可继承，命中即整棵子树跳过
    if (style.display === 'none' || style.visibility === 'hidden') return '';
    if (el.tagName === 'BR') return '\n';

    const inner = Array.from(el.childNodes)
      .map(walk)
      .join('');
    return BLOCK_DISPLAY.has(style.display) ? `\n${inner}\n` : inner;
  };

  return walk(root)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

/** 结构化文本明显短于 innerText 时说明布局识别不准，退回 innerText 保底 */
function readableText(root: HTMLElement): string {
  const structured = structuredText(root);
  const fallback = root.innerText || '';
  return structured.length * 2 < fallback.length ? fallback : structured;
}

const SECTION_CONTAINER_SELECTOR = '[class*="section"], [class*="card"], [class*="item"], [class*="group"]';

/** 在容器文本里按标题行切分：取本标题之后、下一个已知标题之前的内容。
 *  所有分区共用一个大卡片时各自容器选择器会爬到同一最外层，不切分三段就互为全集。 */
function sliceSectionBody(containerText: string, title: string, otherTitles: string[]): string {
  const lines = clean(containerText).split('\n');
  const start = lines.findIndex((line) => line.trim() === title);
  if (start < 0) {
    return lines
      .filter((line) => line.trim() !== title)
      .join('\n')
      .trim();
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => otherTitles.includes(line.trim()));
  return (end >= 0 ? rest.slice(0, end) : rest).join('\n').trim();
}

function findSection(headings: { el: HTMLElement; title: string }[], pattern: RegExp): string {
  for (const { el: heading, title } of headings) {
    if (!pattern.test(title)) continue;
    if (!heading.parentElement) continue;

    const otherHeadings = headings.filter((item) => item.el !== heading);
    // 从父节点向上找第一个「不再包含其他已匹配标题」的分区容器：
    // 标题自身的 class 也可能含 "section"（如 section-title），从父节点起步避免命中自己；
    // 共用大卡片时外层容器含全部标题，必须拒绝，改走按标题行切分。
    let container: HTMLElement | null = null;
    for (let node: HTMLElement | null = heading.parentElement; node; node = node.parentElement) {
      if (!node.matches(SECTION_CONTAINER_SELECTOR)) continue;
      if (otherHeadings.some((item) => node!.contains(item.el))) continue;
      container = node;
      break;
    }
    // 找不到独占容器：退回最近的分区样式祖先（或父节点），靠标题行切分截取本段
    container ??=
      heading.parentElement.closest<HTMLElement>(SECTION_CONTAINER_SELECTOR) ?? heading.parentElement;

    const body = sliceSectionBody(
      readableText(container),
      title,
      otherHeadings.map((item) => item.title),
    );

    if (body.length > 8) return body;
  }
  return '';
}

function pickName(): string {
  const selectors = [
    '[class*="resume"] [class*="user-name"]',
    '[class*="resume"] [class*="userName"]',
    '[class*="resume"] [class*="name"]',
    '[class*="user-name"]',
    '[class*="userName"]',
    '[class*="name"]',
    'h1',
  ];
  for (const selector of selectors) {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const line = clean(el.innerText || '').split('\n')[0]?.trim() ?? '';
    if (line && line.length <= 24) return line;
  }
  return '';
}

export function extractResume(): Resume {
  const headings = Array.from(
    document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, [class*="title"], [class*="header"]'),
  )
    .map((el) => ({ el, title: clean(el.innerText || '') }))
    .filter(({ title }) => title.length > 0 && title.length <= 14);

  const sections: ResumeSection[] = [];
  for (const { key, label, pattern } of SECTIONS) {
    const text = findSection(headings, pattern);
    if (text) sections.push({ key, label, text });
  }

  const bodyText = document.body?.innerText ?? '';
  // 前后非数字边界：没有边界时会从 16 位订单号里截出假手机号同步给桌面端
  const phone = /(?<!\d)1[3-9]\d{9}(?!\d)/.exec(bodyText)?.[0] ?? '';
  const email = /[\w.+-]+@[\w-]+\.[\w.]+/.exec(bodyText)?.[0] ?? '';

  return {
    name: pickName(),
    phone,
    email,
    sections,
    text: clean(bodyText).slice(0, 40_000),
    url: location.href,
    syncedAt: Date.now(),
  };
}
