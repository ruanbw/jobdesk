export interface FilterRules {
  enabled: boolean;
  excludeCompanies: string[];
  excludeKeywords: string[];
  minSalaryK: number;
  hideInactiveHR: boolean;
  dimViewed: boolean;
  autoHideFlagged: boolean;
}

export const DEFAULT_FILTER_RULES: FilterRules = {
  enabled: true,
  excludeCompanies: [],
  excludeKeywords: ['外包', '驻场', '劳务派遣'],
  minSalaryK: 0,
  hideInactiveHR: true,
  dimViewed: true,
  autoHideFlagged: false,
};

export interface JobCardInput {
  title: string;
  company: string;
  salary: string;
  hrActive: string;
  tags: string[];
}

export interface JobEvaluation {
  reasons: string[];
  flagged: boolean;
}

export function normalizeStringList(items?: readonly string[] | null): string[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (typeof raw !== 'string') continue;
    const item = raw.trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function normalizeFilterRules(input?: Partial<FilterRules> | null): FilterRules {
  if (!input || typeof input !== 'object') {
    return {
      ...DEFAULT_FILTER_RULES,
      excludeCompanies: [...DEFAULT_FILTER_RULES.excludeCompanies],
      excludeKeywords: [...DEFAULT_FILTER_RULES.excludeKeywords],
    };
  }
  const rawSalaryK =
    typeof input.minSalaryK === 'number' && Number.isFinite(input.minSalaryK)
      ? Math.floor(input.minSalaryK)
      : DEFAULT_FILTER_RULES.minSalaryK;
  // 上下界都要夹：只夹下界时，手填 5000 会让所有月薪岗位都被判「薪资过低」
  const minSalaryK = Math.min(MAX_MIN_SALARY_K, Math.max(0, rawSalaryK));

  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_FILTER_RULES.enabled,
    excludeCompanies:
      input.excludeCompanies === undefined
        ? [...DEFAULT_FILTER_RULES.excludeCompanies]
        : normalizeStringList(input.excludeCompanies),
    excludeKeywords:
      input.excludeKeywords === undefined
        ? [...DEFAULT_FILTER_RULES.excludeKeywords]
        : normalizeStringList(input.excludeKeywords),
    minSalaryK,
    hideInactiveHR:
      typeof input.hideInactiveHR === 'boolean' ? input.hideInactiveHR : DEFAULT_FILTER_RULES.hideInactiveHR,
    dimViewed: typeof input.dimViewed === 'boolean' ? input.dimViewed : DEFAULT_FILTER_RULES.dimViewed,
    autoHideFlagged:
      typeof input.autoHideFlagged === 'boolean' ? input.autoHideFlagged : DEFAULT_FILTER_RULES.autoHideFlagged,
  };
}

/** 最低期望薪资上限：超过这个值只会让所有正常岗位都被判「薪资过低」 */
export const MAX_MIN_SALARY_K = 999;

/** 跳过日薪、时薪、周薪、次结、面议等非月薪 K 格式，避免误杀 */
const NON_MONTHLY_SALARY_RE = /面议|\/\s*[天日时周次年]|元\s*\/\s*[天日时周次年]|日结|时薪|小时|按天|按次|年薪/i;

type SalaryUnit = 'wan' | 'qian' | 'k' | 'yuan' | 'none';

interface SalaryToken {
  /** 原始数字（尚未按单位折算） */
  amount: number;
  unit: SalaryUnit;
  /** 「2万5千」复合写法折算后的千位数，unit 为 wan 时非 0 */
  extraQian: number;
  start: number;
  end: number;
}

/** 金额词元：数字 + 可选单位，含「2万5千」复合写法。此前按 千-万→K→万→元 的分支顺序匹配，
 *  跨单位区间（10K-1.5万）会落进单值分支把左数当单值（上限取错）、裸数字与单值千则完全不解析；
 *  改为先统一切词元、左右各自折算，缺单位的一侧继承另一侧的单位。 */
const SALARY_TOKEN_RE = /(\d+(?:\.\d+)?)(?:\s*万(?:\s*(\d+(?:\.\d+)?)\s*千)?|\s*([kK千])|\s*(元(?:\s*\/\s*月)?)?)?/g;

function tokenizeSalary(text: string): SalaryToken[] {
  const tokens: SalaryToken[] = [];
  SALARY_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SALARY_TOKEN_RE.exec(text)) !== null) {
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) continue;
    const hasWan = /万/.test(match[0]!.slice(match[1]!.length));
    const unitLetter = match[3];
    const hasYuan = match[4] !== undefined;
    tokens.push({
      amount,
      unit: hasWan ? 'wan' : unitLetter ? (unitLetter === '千' ? 'qian' : 'k') : hasYuan ? 'yuan' : 'none',
      extraQian: match[2] !== undefined ? Number(match[2]) : 0,
      start: match.index,
      end: match.index + match[0].length,
    });
    if (match[0].length === 0) SALARY_TOKEN_RE.lastIndex += 1;
  }
  return tokens;
}

/** 按单位折算成 K；unit 为 none 时返回 null，由调用方决定继承或按元处理 */
function tokenToK(token: SalaryToken): number | null {
  switch (token.unit) {
    case 'wan':
      return token.amount * 10 + token.extraQian;
    case 'qian':
    case 'k':
      return token.amount;
    case 'yuan':
      return token.amount / 1000;
    default:
      return null;
  }
}

export function parseSalaryRangeK(salaryText: string): { min: number; max: number } | null {
  // 千分位写法（20,000-30,000 元/月）先剥逗号，否则词元切分全落空
  const text = (salaryText || '').replace(/\u00a0/g, ' ').replace(/(\d),(?=\d)/g, '$1').trim();
  if (!text || NON_MONTHLY_SALARY_RE.test(text)) return null;
  // 「10K以上」是下限不是单值：上限按无上限处理，否则 evaluateJobCard 会拿 max 与门槛比而误标低薪
  const openEnded = /(?:以上|\+(?!\d)|\d\s*起(?:\s|$|·))/.test(text);

  const tokens = tokenizeSalary(text);
  if (!tokens.length) return null;

  const RANGE_SEP_RE = /^[\s\-~～—–至]+$/;
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const left = tokens[i]!;
    const right = tokens[i + 1]!;
    if (!RANGE_SEP_RE.test(text.slice(left.end, right.start))) continue;
    // 缺单位的一侧继承另一侧单位；两侧都缺单位时按「元」折算（裸数字区间如 8000-12000）
    const leftK =
      tokenToK(left) ?? (right.unit !== 'none' ? tokenToK({ ...left, unit: right.unit }) : left.amount >= 1000 ? left.amount / 1000 : null);
    const rightK =
      tokenToK(right) ?? (left.unit !== 'none' ? tokenToK({ ...right, unit: left.unit }) : right.amount >= 1000 ? right.amount / 1000 : null);
    if (leftK === null || rightK === null) continue;
    return makeRange(leftK, rightK);
  }

  // 单值：带单位直接折算；裸数字只有达到千位（元/月量级）才当薪资，避免把「13薪」等杂数当金额
  const only = tokens[0]!;
  const singleK = tokenToK(only) ?? (only.amount >= 1000 ? only.amount / 1000 : null);
  if (singleK === null) return null;
  return makeRange(singleK, openEnded ? Infinity : singleK);
}

function makeRange(a: number, b: number): { min: number; max: number } | null {
  if (!Number.isFinite(a) || !(Number.isFinite(b) || b === Infinity) || a <= 0 || b <= 0) return null;
  return a <= b ? { min: a, max: b } : { min: b, max: a };
}

const ACTIVE_HR_RE = /在线|刚刚活跃|刚刚|今日活跃|今天活跃|昨日活跃|昨天活跃|本周活跃|本星期活跃|\d+\s*(?:分钟|小时|日|天)内活跃|本月活跃/;

const INACTIVE_HR_PATTERNS: RegExp[] = [
  /(?:半年前|一年前|1年前|\d+\s*年前|年前|很久未|长期未|长时间未)\s*活跃?/,
  /(?:近半年|半年内|近六个月|近6个月)\s*活跃?/,
  /近?\s*(?:[2-9]|1[0-2]|[二两三四五六七八九十])\s*个?月(?:内|前)?\s*活跃/,
  /(?:半年前|半年内)/,
  /(?:[2-9]|1[0-2]|[二两三四五六七八九十])\s*个?月(?:前|内)/,
];

export function isInactiveHR(activeText: string): string | null {
  const text = (activeText || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  // 先判不活跃：整节点文本可能同时含「刚刚在线」与「半年内活跃」，泛化的活跃短语
  // （在线/刚刚）不应压过具体的长期未活跃短语；纯活跃文本不会命中下面的不活跃模式。
  for (const pattern of INACTIVE_HR_PATTERNS) {
    const match = pattern.exec(text);
    if (match?.[0]) {
      return match[0].trim();
    }
  }
  if (ACTIVE_HR_RE.test(text)) return null;
  return null;
}

export function evaluateJobCard(card: JobCardInput, rules: FilterRules): JobEvaluation {
  if (!rules.enabled) {
    return { reasons: [], flagged: false };
  }

  const reasons: string[] = [];
  const companyLower = (card.company || '').toLowerCase();

  for (const raw of rules.excludeCompanies ?? []) {
    const kw = raw.trim();
    if (!kw) continue;
    if (companyLower.includes(kw.toLowerCase())) {
      reasons.push(`黑名单公司: ${kw}`);
      break;
    }
  }

  const haystack = [card.title || '', card.company || '', ...(card.tags ?? [])].join(' ').toLowerCase();
  const matchedKeywords = new Set<string>();
  for (const raw of rules.excludeKeywords ?? []) {
    const kw = raw.trim();
    if (!kw) continue;
    const kwLower = kw.toLowerCase();
    if (matchedKeywords.has(kwLower)) continue;
    if (haystack.includes(kwLower)) {
      matchedKeywords.add(kwLower);
      reasons.push(`排雷关键词: ${kw}`);
    }
  }

  if (rules.minSalaryK > 0) {
    const range = parseSalaryRangeK(card.salary || '');
    if (range !== null && range.max < rules.minSalaryK) {
      reasons.push(`薪资低于 ${rules.minSalaryK}K`);
    }
  }

  if (rules.hideInactiveHR) {
    const inactive = isInactiveHR(card.hrActive || '');
    if (inactive) {
      reasons.push(`HR 长期不活跃（${inactive}）`);
    }
  }

  return {
    reasons,
    flagged: reasons.length > 0,
  };
}
