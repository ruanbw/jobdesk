import type { Resume, ResumeSection } from '../api.ts';

/** BOSS 的在线简历页（编辑态） */
export const RESUME_URL = /^https?:\/\/([a-z0-9-]+\.)*zhipin\.com\/(web\/)?geek\/resume/i;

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

/** 找分区标题：复用单次标题查询，命中关键词后取所在容器的正文 */
function findSection(headings: { el: HTMLElement; title: string }[], pattern: RegExp): string {
  for (const { el: heading, title } of headings) {
    if (!pattern.test(title)) continue;

    const container =
      heading.closest<HTMLElement>('[class*="section"], [class*="card"], [class*="item"], [class*="group"]') ??
      heading.parentElement;
    if (!container) continue;

    const body = clean(container.innerText || '')
      .split('\n')
      .filter((line) => line.trim() !== title)
      .join('\n')
      .trim();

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
  const phone = /1[3-9]\d{9}/.exec(bodyText)?.[0] ?? '';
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
