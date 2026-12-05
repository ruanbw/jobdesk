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

/** 找分区标题：标题本身要短，命中关键词后取所在容器的正文 */
function findSection(pattern: RegExp): string {
  const headings = Array.from(
    document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, [class*="title"], [class*="header"]'),
  );

  for (const heading of headings) {
    const title = clean(heading.innerText || '');
    if (!title || title.length > 14 || !pattern.test(title)) continue;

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

function firstMatch(pattern: RegExp): string {
  const text = document.body?.innerText ?? '';
  return pattern.exec(text)?.[0] ?? '';
}

export function extractResume(): Resume {
  const sections: ResumeSection[] = [];
  for (const { key, label, pattern } of SECTIONS) {
    const text = findSection(pattern);
    if (text) sections.push({ key, label, text });
  }

  const nameEl = document.querySelector<HTMLElement>('[class*="name"], [class*="userName"], h1');
  const name = nameEl ? (clean(nameEl.innerText || '').split('\n')[0] ?? '') : '';

  return {
    name,
    phone: firstMatch(/1[3-9]\d{9}/),
    email: firstMatch(/[\w.+-]+@[\w-]+\.[\w.]+/),
    sections,
    text: clean(document.body?.innerText ?? '').slice(0, 40_000),
    url: location.href,
    syncedAt: Date.now(),
  };
}
