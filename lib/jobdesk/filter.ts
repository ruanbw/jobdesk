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

export function parseSalaryRangeK(salaryText: string): { min: number; max: number } | null {
  // 千分位写法（20,000-30,000 元/月）先剥逗号，否则区间正则全落空、单值也取不到
  const text = (salaryText || '').replace(/\u00a0/g, ' ').replace(/(\d),(?=\d)/g, '$1').trim();
  if (!text || NON_MONTHLY_SALARY_RE.test(text)) return null;
  // 「10K以上」是下限不是单值：上限按无上限处理，否则 evaluateJobCard 会拿 max 与门槛比而误标低薪
  const openEnded = /(?:以上|\+(?!\d)|\d\s*起(?:\s|$|·))/.test(text);

  // 「8千-1.2万」这类跨单位区间：左侧是千、右侧是万。必须先于 kRange/wanRange
  // 判定，否则 wanRange 会把「8千」的 8 当成 8 万，得出 12-80K（放大近 7 倍）。
  const qianWanRange = /(\d+(?:\.\d+)?)\s*千\s*[-~～—–至]\s*(\d+(?:\.\d+)?)\s*万/.exec(text);
  if (qianWanRange) {
    return makeRange(Number(qianWanRange[1]), Number(qianWanRange[2]) * 10);
  }

  const kRange = /(\d+(?:\.\d+)?)\s*[kK千]?\s*[-~～—–至]\s*(\d+(?:\.\d+)?)\s*(?:[kK](?![a-zA-Z])|千)/.exec(text);
  if (kRange) {
    return makeRange(Number(kRange[1]), Number(kRange[2]));
  }

  const wanRange = /(\d+(?:\.\d+)?)\s*万?\s*[-~～—–至]\s*(\d+(?:\.\d+)?)\s*万/.exec(text);
  if (wanRange) {
    return makeRange(Number(wanRange[1]) * 10, Number(wanRange[2]) * 10);
  }

  const yuanRange = /(\d{4,6})\s*[-~～—–至]\s*(\d{4,6})\s*元(?:\s*\/\s*月)?/.exec(text);
  if (yuanRange) {
    return makeRange(Number(yuanRange[1]) / 1000, Number(yuanRange[2]) / 1000);
  }

  const singleK = /(\d+(?:\.\d+)?)\s*[kK](?![a-zA-Z])/.exec(text);
  if (singleK) {
    const val = Number(singleK[1]);
    return makeRange(val, openEnded ? Infinity : val);
  }

  // 单值「1.5万」月薪（无区间、非「30万/年」这类年薪，后者已被 NON_MONTHLY 挡掉）
  const singleWan = /(\d+(?:\.\d+)?)\s*万/.exec(text);
  if (singleWan) {
    const val = Number(singleWan[1]) * 10;
    return makeRange(val, openEnded ? Infinity : val);
  }

  const singleYuan = /(\d{4,6})\s*元(?:\s*\/\s*月)?/.exec(text);
  if (singleYuan) {
    const val = Number(singleYuan[1]) / 1000;
    return makeRange(val, openEnded ? Infinity : val);
  }

  return null;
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
