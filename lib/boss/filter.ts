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
  const minSalaryK =
    typeof input.minSalaryK === 'number' && Number.isFinite(input.minSalaryK)
      ? Math.max(0, Math.floor(input.minSalaryK))
      : DEFAULT_FILTER_RULES.minSalaryK;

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

/** 跳过日薪、时薪、周薪、次结、面议等非月薪 K 格式，避免误杀 */
const NON_MONTHLY_SALARY_RE = /面议|\/\s*[天日时周次年]|元\s*\/\s*[天日时周次年]|日结|时薪|小时|按天|按次|年薪/i;

/**
 * 解析 BOSS 常见月薪文案为千元（K）区间：
 * - "15-25K" / "20-35K·15薪" / "18-28k" -> { min, max }
 * - "15K-25K" / "25K" -> { min, max }
 * - "8000-12000元/月" -> { min: 8, max: 12 }
 * - "400-500元/天" / "面议" -> null
 */
export function parseSalaryRangeK(salaryText: string): { min: number; max: number } | null {
  const text = (salaryText || '').replace(/\u00a0/g, ' ').trim();
  if (!text || NON_MONTHLY_SALARY_RE.test(text)) return null;

  // 1. 常见 K/k/千 区间：15-25K、20-35K·15薪、18-28k、15K-25K、8-12千
  const kRange = /(\d+(?:\.\d+)?)\s*[kK千]?\s*[-~～—–至]\s*(\d+(?:\.\d+)?)\s*(?:[kK](?![a-zA-Z])|千)/.exec(text);
  if (kRange) {
    return makeRange(Number(kRange[1]), Number(kRange[2]));
  }

  // 2. 月薪万区间：1.5-2.5万、1.5-2.5万/月（已排除 /年 与 年薪）
  const wanRange = /(\d+(?:\.\d+)?)\s*万?\s*[-~～—–至]\s*(\d+(?:\.\d+)?)\s*万/.exec(text);
  if (wanRange) {
    return makeRange(Number(wanRange[1]) * 10, Number(wanRange[2]) * 10);
  }

  // 3. 元/月区间：8000-12000元/月
  const yuanRange = /(\d{4,6})\s*[-~～—–至]\s*(\d{4,6})\s*元(?:\s*\/\s*月)?/.exec(text);
  if (yuanRange) {
    return makeRange(Number(yuanRange[1]) / 1000, Number(yuanRange[2]) / 1000);
  }

  // 4. 单值 K：如 25K / 30K·14薪
  const singleK = /(\d+(?:\.\d+)?)\s*[kK](?![a-zA-Z])/.exec(text);
  if (singleK) {
    const val = Number(singleK[1]);
    return makeRange(val, val);
  }

  return null;
}

function makeRange(a: number, b: number): { min: number; max: number } | null {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  return a <= b ? { min: a, max: b } : { min: b, max: a };
}

/** 明确的高活跃信号，命中直接放行 */
const ACTIVE_HR_RE = /在线|刚刚活跃|刚刚|今日活跃|今天活跃|昨日活跃|昨天活跃|本周活跃|本星期活跃|\d+\s*(?:分钟|小时|日|天)内活跃|本月活跃/;

/** 明确的低活跃信号 */
const INACTIVE_HR_PATTERNS: RegExp[] = [
  /(?:半年前|一年前|1年前|\d+\s*年前|年前|很久未|长期未|长时间未)\s*活跃?/,
  /(?:近半年|半年内|近六个月|近6个月)\s*活跃?/,
  /近?\s*(?:[2-9]|1[0-2]|[二两三四五六七八九十])\s*个?月(?:内|前)?\s*活跃/,
  /(?:半年前|半年内)/,
  /(?:[2-9]|1[0-2]|[二两三四五六七八九十])\s*个?月(?:前|内)/,
];

/**
 * 识别 BOSS 列表页/卡片上常见的低活跃 HR 文案。
 * 命中时返回提取出的低活跃标签，正常活跃或未识别返回 null。
 */
export function isInactiveHR(activeText: string): string | null {
  const text = (activeText || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (ACTIVE_HR_RE.test(text)) return null;

  for (const pattern of INACTIVE_HR_PATTERNS) {
    const match = pattern.exec(text);
    if (match?.[0]) {
      return match[0].trim();
    }
  }
  return null;
}

/**
 * 综合评估单个岗位卡片是否命中排雷规则。
 */
export function evaluateJobCard(card: JobCardInput, rules: FilterRules): JobEvaluation {
  if (!rules.enabled) {
    return { reasons: [], flagged: false };
  }

  const reasons: string[] = [];
  const companyLower = (card.company || '').toLowerCase();

  // 1. 黑名单公司
  for (const raw of rules.excludeCompanies ?? []) {
    const kw = raw.trim();
    if (!kw) continue;
    if (companyLower.includes(kw.toLowerCase())) {
      reasons.push(`黑名单公司: ${kw}`);
      break;
    }
  }

  // 2. 排雷关键词（匹配职位名、公司名与标签）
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

  // 3. 最低期望薪资上限（K）
  if (rules.minSalaryK > 0) {
    const range = parseSalaryRangeK(card.salary || '');
    if (range !== null && range.max < rules.minSalaryK) {
      reasons.push(`薪资低于 ${rules.minSalaryK}K`);
    }
  }

  // 4. 低活跃 HR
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
