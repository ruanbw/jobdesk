/**
 * 招聘站来源模型。
 *
 * 三个站点的岗位字段大体同构（标题 / 薪资 / 公司 / 标签 / 描述 / 链接），
 * 但 URL 形态、DOM 结构与岗位 ID 规则各不相同。这里只收敛「来源」这一层：
 * 站点识别、详情页判定、岗位 ID。具体字段抓取在 extract.ts 的适配器里。
 */

export type JobSource = 'boss' | 'liepin' | 'zhilian';

export interface JobSourceMeta {
  id: JobSource;
  /** 界面上的来源名 */
  label: string;
  /** 列表角标用的短名 */
  short: string;
  /** 品牌色：角标底色与描边按它调和透明度 */
  color: string;
  /** 命中该站点任意页面（含列表页、详情页、沟通页） */
  host: RegExp;
}

export const JOB_SOURCES: Record<JobSource, JobSourceMeta> = {
  boss: {
    id: 'boss',
    label: 'BOSS直聘',
    short: 'BOSS',
    color: '#00a6a6',
    host: /^https?:\/\/(?:[a-z0-9-]+\.)*zhipin\.com(?::\d+)?(?:\/|$)/i,
  },
  liepin: {
    id: 'liepin',
    label: '猎聘',
    short: '猎聘',
    color: '#e8590c',
    host: /^https?:\/\/(?:[a-z0-9-]+\.)*liepin\.com(?::\d+)?(?:\/|$)/i,
  },
  zhilian: {
    id: 'zhilian',
    label: '智联招聘',
    short: '智联',
    color: '#1c5fdc',
    host: /^https?:\/\/(?:[a-z0-9-]+\.)*zhaopin\.com(?::\d+)?(?:\/|$)/i,
  },
};

export const JOB_SOURCE_IDS: JobSource[] = ['boss', 'liepin', 'zhilian'];

const DEFAULT_SOURCE: JobSource = 'boss';

/** 从任意 URL 识别来源；不属于三个站点时返回 null（不是招聘站页面） */
export function detectSource(url?: string): JobSource | null {
  if (!url) return null;
  for (const meta of JOB_SOURCE_IDS.map((id) => JOB_SOURCES[id])) {
    if (meta.host.test(url)) return meta.id;
  }
  return null;
}

/** 把可能来自旧数据 / 用户输入的来源值收敛成合法来源（空值按 BOSS 处理，与库里的默认值一致） */
export function normalizeJobSource(value?: string | null): JobSource {
  const raw = (value ?? '').trim().toLowerCase();
  if (!raw) return DEFAULT_SOURCE;
  return (JOB_SOURCE_IDS as string[]).includes(raw) ? (raw as JobSource) : DEFAULT_SOURCE;
}

export function sourceMeta(value?: string | null): JobSourceMeta {
  return JOB_SOURCES[normalizeJobSource(value)];
}

export function sourceLabel(value?: string | null): string {
  return sourceMeta(value).label;
}

export function sourceShort(value?: string | null): string {
  return sourceMeta(value).short;
}

/**
 * 岗位 ID 必须跨站唯一：三站都可能有同一个纯数字 ID。
 * BOSS 沿用历史规则（`<id>.html`，库里的旧数据不能失效），新站点加来源前缀。
 */
export function jobId(url: string): string {
  const raw = (url || '').trim();
  if (!raw) return '';

  const bossID = /\/job_detail\/([^/?#]+)/.exec(raw)?.[1];
  if (bossID) return bossID;

  if (JOB_SOURCES.liepin.host.test(raw)) {
    // 企业直招页 /job/<id>.shtml，猎头职位页 /a/<id>.shtml
    const liepinID = /\/job\/([^/?#]+?)(?:\.shtml)?(?:[?#]|$)/.exec(raw)?.[1]
      ?? /\/a\/([^/?#]+?)(?:\.shtml)?(?:[?#]|$)/.exec(raw)?.[1];
    if (liepinID) return `liepin-${liepinID}`;
  }

  if (JOB_SOURCES.zhilian.host.test(raw)) {
    const modern = /\/jobdetail\/([^/?#]+?)(?:\.htm)?(?:[?#]|$)/.exec(raw)?.[1];
    if (modern) return `zhilian-${modern}`;
    // 老版详情页只在 jobs 子域：jobs.zhaopin.com/CC123J456.htm
    // 主站的 /companydetail/xxx.htm 是公司页，不能当成岗位
    const legacy =
      /^https?:\/\/jobs\.zhaopin\.com\/([A-Za-z0-9]+)\.htm/.exec(raw)?.[1] ??
      /^\/([A-Za-z0-9]+)\.htm/.exec(raw)?.[1];
    if (legacy) return `zhilian-${legacy}`;
  }

  // 取不到时原样返回，调用方据此判断是否拿到了可用 ID
  return raw;
}

/** 是否为某站的岗位详情页（列表页 / 沟通页都不算） */
export function isJobDetailUrl(url?: string): boolean {
  if (!url) return false;
  const source = detectSource(url);
  if (!source) return false;
  if (source === 'boss') return /\/job_detail\/[^/?#]+/i.test(url);
  if (source === 'liepin') return /\/(?:job|a)\/[^/?#]+\.shtml(?:[?#]|$)/i.test(url);
  return (
    /\/jobdetail\/[^/?#]+\.htm(?:[?#]|$)/i.test(url) ||
    /^https?:\/\/jobs\.zhaopin\.com\/[A-Za-z0-9]+\.htm(?:[?#]|$)/i.test(url)
  );
}

/** 当前页面链接里的来源；用于 content script 判断住在哪个站 */
export function currentSource(url: string): JobSource | null {
  return detectSource(url);
}

/** 把 #rrggbb 与透明度转成 rgba()：来源角标用品牌色的浅底 + 描边 */
export function tintColor(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  if (![r, g, b].every((part) => Number.isFinite(part))) return `rgba(0, 0, 0, ${alpha})`;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
