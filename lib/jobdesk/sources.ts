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

/** 先用 URL 解析出 hostname 与 pathname，再分别判定来源与路径形态。
 *  早期实现直接在整串上做子串正则，查询串里的 `/job_detail/` 会被误当成岗位 ID，
 *  还可能与 BOSS 的无前缀 ID 碰撞；现在宿主与路径永远分开判定。 */
function parseWebUrl(raw: string): { hostname: string; pathname: string } | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return { hostname: parsed.hostname.toLowerCase(), pathname: parsed.pathname };
  } catch {
    // 相对路径（列表卡片在补全成绝对 URL 之前）：只有路径、没有宿主
    const path = value.split(/[?#]/)[0] ?? '';
    return path.startsWith('/') ? { hostname: '', pathname: path } : null;
  }
}

function sourceFromHostname(hostname: string): JobSource | null {
  if (!hostname) return null;
  if (hostname === 'zhipin.com' || hostname.endsWith('.zhipin.com')) return 'boss';
  if (hostname === 'liepin.com' || hostname.endsWith('.liepin.com')) return 'liepin';
  if (hostname === 'zhaopin.com' || hostname.endsWith('.zhaopin.com')) return 'zhilian';
  return null;
}

/** 从任意 URL 识别来源；不属于三个站点时返回 null（不是招聘站页面） */
export function detectSource(url?: string): JobSource | null {
  if (!url) return null;
  const parsed = parseWebUrl(url);
  return parsed ? sourceFromHostname(parsed.hostname) : null;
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

/** 三站详情页路径形态（只对 pathname 匹配；后缀 .html/.htm/.shtml 统一剥除，容忍尾随斜杠）。
 *  BOSS 的捕获组保留 `.html` 后缀：库里历史数据就是 `<id>.html`，改了会全部对不上。 */
const BOSS_DETAIL_RE = /^\/job_detail\/([^/]+?)\/?$/i;
const LIEPIN_DETAIL_RE = /^\/(?:job|a)\/([^/]+?)(?:\.shtml|\.html?)?\/?$/i;
const ZHILIAN_DETAIL_RE = /^\/jobdetail\/([^/]+?)(?:\.html?)?\/?$/i;
/** 老版智联详情页：只允许 jobs 子域的裸 ID 路径，主站的 /companydetail/ 是公司页 */
const ZHILIAN_LEGACY_RE = /^\/([A-Za-z0-9]+)(?:\.html?)?\/?$/i;

function isLegacyHost(hostname: string): boolean {
  return hostname === 'jobs.zhaopin.com';
}

/**
 * 岗位 ID 必须跨站唯一：三站都可能有同一个纯数字 ID。
 * BOSS 沿用历史规则（`<id>.html`，库里的旧数据不能失效），新站点加来源前缀。
 * 取不到 ID（非详情页、未知宿主）返回空串，由调用方门控，不要拿整条 URL 当 ID 用——
 * 那会让同一岗位在「整串 ID」与「正常 ID」下各建一份档案，跨站还可能碰撞。
 */
export function jobId(url: string): string {
  const parsed = parseWebUrl(url || '');
  if (!parsed) return '';
  const { hostname, pathname } = parsed;
  const source = sourceFromHostname(hostname);

  // 宿主不是三个招聘站：路径再像也不能认（防站外页面伪造 BOSS 式 ID）
  if (hostname && !source) return '';

  if (source === 'boss' || !hostname) {
    const bossID = BOSS_DETAIL_RE.exec(pathname)?.[1];
    if (bossID) return bossID;
  }

  if (source === 'liepin' || !hostname) {
    // 企业直招页 /job/<id>.shtml，猎头职位页 /a/<id>.shtml
    const liepinID = LIEPIN_DETAIL_RE.exec(pathname)?.[1];
    if (liepinID) return `liepin-${liepinID}`;
  }

  if (source === 'zhilian' || !hostname) {
    const modern = ZHILIAN_DETAIL_RE.exec(pathname)?.[1];
    if (modern) return `zhilian-${modern}`;
    // 老版详情页只在 jobs 子域；相对路径无法核实宿主，按此形态兜底
    if (!hostname || isLegacyHost(hostname)) {
      const legacy = ZHILIAN_LEGACY_RE.exec(pathname)?.[1];
      if (legacy) return `zhilian-${legacy}`;
    }
  }

  return '';
}

/** 是否为某站的岗位详情页（列表页 / 沟通页都不算）；只看 pathname，查询串里的子串不算 */
export function isJobDetailUrl(url?: string): boolean {
  if (!url) return false;
  const parsed = parseWebUrl(url);
  if (!parsed) return false;
  const source = sourceFromHostname(parsed.hostname);
  if (!source) return false;
  if (source === 'boss') return BOSS_DETAIL_RE.test(parsed.pathname);
  if (source === 'liepin') return LIEPIN_DETAIL_RE.test(parsed.pathname);
  return (
    ZHILIAN_DETAIL_RE.test(parsed.pathname) ||
    (isLegacyHost(parsed.hostname) && ZHILIAN_LEGACY_RE.test(parsed.pathname))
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
