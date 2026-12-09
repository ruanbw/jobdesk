import {
  DEFAULT_FILTER_RULES,
  normalizeFilterRules,
  type FilterRules,
} from '@/lib/jobdesk/filter.ts';
import type { JobSource } from '@/lib/jobdesk/sources.ts';
import { browser } from 'wxt/browser';

export { DEFAULT_FILTER_RULES, normalizeFilterRules, type FilterRules };

export interface ViewedJobSummary {
  id: string;
  visits: number;
  title: string;
}

export interface ListContext {
  online: boolean;
  viewedJobs: Record<string, ViewedJobSummary>;
  filterRules: FilterRules;
}

export type MatchLevel = '' | 'high' | 'medium' | 'low';

/** 求职进度阶段：空字符串表示仅浏览，尚未进入投递流程 */
export type JobStage =
  | ''
  | 'saved'
  | 'greeted'
  | 'applied'
  | 'interviewing'
  | 'offer'
  | 'rejected'
  | 'ignored';

export interface Job {
  id: string;
  /** 岗位来源：boss / liepin / zhilian；老版本桌面端可能不返回，界面按 boss 兜底 */
  source?: JobSource;
  title: string;
  salary: string;
  company: string;
  meta: string[];
  tags: string[];
  description: string;
  url: string;
  visits: number;
  firstSeen: number;
  lastSeen: number;
  matchLevel?: MatchLevel;
  matchGaps?: string[];
  matchTransferable?: string[];
  lastGreeting?: string;
  greetingUpdatedAt?: number;
  stage?: JobStage;
  note?: string;
  stageUpdatedAt?: number;
  pinned?: boolean;
}

/** 扩展上报岗位时不需要 visits/firstSeen 及服务端匹配评估、打招呼语字段 */
export type JobInput = Omit<
  Job,
  | 'visits'
  | 'firstSeen'
  | 'lastSeen'
  | 'matchLevel'
  | 'matchGaps'
  | 'matchTransferable'
  | 'lastGreeting'
  | 'greetingUpdatedAt'
  | 'stage'
  | 'note'
  | 'stageUpdatedAt'
  | 'pinned'
>;

export interface ResumeSection {
  key: string;
  label: string;
  text: string;
}

export interface Resume {
  name: string;
  phone: string;
  email: string;
  sections: ResumeSection[];
  text: string;
  url: string;
  syncedAt: number;
}

export interface ProviderSummary {
  id: string;
  name: string;
  kind: string;
  baseUrl: string;
  defaultModel: string;
}

export interface Assessment {
  level: 'high' | 'medium' | 'low' | '';
  gaps: string[];
  transferable: string[];
  /** 本次评估没拿到可用结果（模型未返回 / 超时 / JSON 不可解析），此时 level 为空，库里匹配度未被改动 */
  failed?: boolean;
}

export type GreetTone = 'professional' | 'enthusiastic' | 'concise' | 'story';

export interface GreetPrefs {
  tone: GreetTone;
  maxChars: number;
  extraNote: string;
  customPrompt: string;
  defaultVariants: number;
}

export interface GreetOptions {
  tone?: GreetTone;
  maxChars?: number;
  extraNote?: string;
  customPrompt?: string;
  variants?: number;
}

export interface GreetingResult {
  text: string;
  variants?: string[];
  assessment: Assessment;
  violations: string[];
  regenerated: boolean;
}

export interface ChatTurn {
  role: 'hr' | 'me';
  text: string;
}

export type ReplyScenario = 'auto' | 'salary' | 'leaving' | 'interview' | 'followup';

export interface ReplyRequest {
  job: JobInput;
  messages: ChatTurn[];
  scenario: ReplyScenario;
  hint?: string;
}

export interface ReplyResult {
  replies: string[];
  strategy: string;
}

export interface Settings {
  baseUrl: string;
  /** 本机 API 连接令牌（桌面端设置中复制）；为空时不带 Authorization 头 */
  token?: string;
}

export const DEFAULT_BASE_URL = 'http://127.0.0.1:7382';
const SETTINGS_KEY = 'jobdesk:settings';
const FILTER_RULES_KEY = 'jobdesk:filterRules';
// 离线期间改过规则、还没推给桌面端
const FILTER_RULES_DIRTY_KEY = 'jobdesk:filterRulesDirty';

/** 连接令牌只配发往本机回环地址：桌面端本身只接受回环 Host，
 *  非回环（含 https、局域网域名、带账号密码/路径/查询的地址）一律拒绝，
 *  避免把令牌明文发给任意地址，也避免拼出畸形请求路径。 */
export function normalizeBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/\/+$/, '');
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:') return null;
  const hostname = parsed.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  // 只保留 origin：桌面端 API 挂在根路径，带 pathname 的地址拼 /api 会拼错
  return parsed.origin;
}

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  const value = (stored[SETTINGS_KEY] as Partial<Settings> | undefined) ?? {};
  // 类型守卫：存储被写坏（如 {baseUrl:123}）时回落默认，而不是让此后每个请求都抛错
  return {
    baseUrl: normalizeBaseUrl(value.baseUrl) ?? DEFAULT_BASE_URL,
    token: typeof value.token === 'string' ? value.token : '',
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function loadCachedFilterRules(): Promise<FilterRules> {
  const stored = await browser.storage.local.get(FILTER_RULES_KEY);
  const value = stored[FILTER_RULES_KEY] as Partial<FilterRules> | undefined;
  return normalizeFilterRules(value);
}

export async function saveCachedFilterRules(rules: Partial<FilterRules>): Promise<FilterRules> {
  const normalized = normalizeFilterRules(rules);
  await browser.storage.local.set({ [FILTER_RULES_KEY]: normalized });
  return normalized;
}

// 本地有未推送的修改时不拉取：远端是旧值，拉下来会把用户刚改的规则抹掉
export async function hasPendingFilterRules(): Promise<boolean> {
  const stored = await browser.storage.local.get(FILTER_RULES_DIRTY_KEY);
  return Boolean(stored[FILTER_RULES_DIRTY_KEY]);
}

const sameRules = (a: FilterRules, b: FilterRules) => JSON.stringify(a) === JSON.stringify(b);

/** 桌面端重新可达时把本地规则推上去；成功才清掉 dirty 标记。
 *  推送期间若本地规则又被改了（设置页与 background 是两个上下文、无共享锁），
 *  旧推送的成功不能清掉新编辑的 dirty——重读比对，不一致就用最新值再推一轮。 */
export async function pushPendingFilterRules(): Promise<boolean> {
  if (!(await hasPendingFilterRules())) return false;
  for (let round = 0; round < 3; round += 1) {
    try {
      const snapshot = await loadCachedFilterRules();
      const res = await api.saveFilterRules(snapshot);
      const current = await loadCachedFilterRules();
      if (!sameRules(current, snapshot)) continue;
      if (res?.filterRules) {
        const saved = await saveCachedFilterRules(res.filterRules);
        const after = await loadCachedFilterRules();
        if (!sameRules(after, saved)) continue;
      }
      await browser.storage.local.set({ [FILTER_RULES_DIRTY_KEY]: false });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function syncFilterRulesFromApp(): Promise<{ rules: FilterRules; online: boolean }> {
  if (await hasPendingFilterRules()) {
    const pushed = await pushPendingFilterRules();
    return { rules: await loadCachedFilterRules(), online: pushed };
  }
  const localBefore = await loadCachedFilterRules();
  try {
    const remote = await api.getSettings();
    // 拉取期间本地可能刚产生未推送的修改：远端是旧值，不许覆盖（dirty 或本地缓存已变化都算）
    if (await hasPendingFilterRules()) {
      return { rules: await loadCachedFilterRules(), online: true };
    }
    if (!sameRules(await loadCachedFilterRules(), localBefore)) {
      return { rules: await loadCachedFilterRules(), online: true };
    }
    if (remote.filterRules) {
      const normalized = await saveCachedFilterRules(remote.filterRules);
      return { rules: normalized, online: true };
    }
    const local = await loadCachedFilterRules();
    return { rules: local, online: true };
  } catch {
    const local = await loadCachedFilterRules();
    return { rules: local, online: false };
  }
}

export async function saveFilterRules(rules: FilterRules): Promise<{ rules: FilterRules; synced: boolean }> {
  const normalized = await saveCachedFilterRules(rules);
  try {
    const res = await api.saveFilterRules(normalized);
    // 先比对再回写响应回显：推送在途窗口里另一个上下文可能已存了新值，
    // 无条件回写旧回显会把它覆盖掉，且覆盖后一致性检查必然「相等」而误报同步成功
    const current = await loadCachedFilterRules();
    if (!sameRules(current, normalized)) {
      await browser.storage.local.set({ [FILTER_RULES_DIRTY_KEY]: true });
      return { rules: current, synced: false };
    }
    const saved = res.filterRules ? await saveCachedFilterRules(res.filterRules) : normalized;
    const after = await loadCachedFilterRules();
    if (!sameRules(after, saved)) {
      await browser.storage.local.set({ [FILTER_RULES_DIRTY_KEY]: true });
      return { rules: after, synced: false };
    }
    await browser.storage.local.set({ [FILTER_RULES_DIRTY_KEY]: false });
    return { rules: saved, synced: true };
  } catch {
    // 记下「还没推上去」：否则下一次 GET_LIST_CONTEXT 用远端旧规则覆盖本地，
    // 用户离线期间的修改就静默消失了
    await browser.storage.local.set({ [FILTER_RULES_DIRTY_KEY]: true });
    return { rules: normalized, synced: false };
  }
}

export function watchFilterRulesChanges(onChange: (rules: FilterRules) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local' || !changes[FILTER_RULES_KEY]) return;
    const next = normalizeFilterRules(changes[FILTER_RULES_KEY].newValue as Partial<FilterRules> | undefined);
    onChange(next);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

/** 从 request() 抛出的错误里读 HTTP 状态码（网络错误为 undefined） */
export function httpStatusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

/** 这条数据本身被拒绝（400 等校验错误）才算永久错误，重试也不会变，调用方应计次丢弃。
 *  401（令牌不符）/403（来源被拒）/404/405（桌面端版本不符）不是数据问题：
 *  用户修复令牌或升级桌面端后同一条数据仍应送达。若把它们计入死信次数，
 *  队列会在用户来得及修复前把岗位/访问逐条丢弃，所以只停队重试、不计数。 */
const NON_PERMANENT_STATUSES = new Set([401, 403, 404, 405, 408, 429]);

export function isPermanentHttpError(err: unknown): boolean {
  const status = httpStatusOf(err);
  return status !== undefined && status >= 400 && status < 500 && !NON_PERMANENT_STATUSES.has(status);
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 5000,
  baseUrlOverride?: string,
  tokenOverride?: string,
): Promise<T> {
  const settings = await getSettings();
  const baseUrl = normalizeBaseUrl(baseUrlOverride ?? settings.baseUrl);
  if (!baseUrl) throw new Error('桌面端地址必须是本机回环 HTTP 地址（如 http://127.0.0.1:7382）');
  const token = tokenOverride ?? settings.token ?? '';
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const err = new Error(`HTTP ${response.status} ${body}`.trim()) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  // 2xx 空体 / 非 JSON 按成功处理：此前无条件 response.json() 会把已成功的请求误判离线并反复重试（visit 还重复计数）
  const text = await response.text().catch(() => '');
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return {} as T;
  }
}

export const api = {
  health: (baseUrl?: string, token?: string) => request<{ ok: boolean }>('/healthz', {}, 5000, baseUrl, token),
  listJobs: (limit = 200) => request<{ jobs: Job[] }>(`/api/jobs?limit=${limit}`).then((r) => r.jobs ?? []),
  postJob: (job: JobInput) => request<{ ok: boolean }>('/api/jobs', { method: 'POST', body: JSON.stringify(job) }),
  postVisit: (jobId: string, visitedAt: number, clientOpId?: string) =>
    request<{ ok: boolean }>(`/api/visits`, {
      method: 'POST',
      body: JSON.stringify(clientOpId ? { jobId, visitedAt, clientOpId } : { jobId, visitedAt }),
    }),
  postResume: (resume: Resume) => request<{ ok: boolean }>('/api/resume', { method: 'POST', body: JSON.stringify(resume) }),
  getResume: () => request<{ resume: Resume | null }>('/api/resume').then((r) => r.resume ?? null),
  providers: () => request<{ ready: boolean; providers: ProviderSummary[] }>('/api/providers'),
  getSettings: () =>
    request<{ theme: string; greetPrefs?: GreetPrefs; filterRules?: FilterRules }>('/api/settings', {}, 2500),
  saveTheme: (theme: string) =>
    request<{ ok: boolean; theme: string; greetPrefs?: GreetPrefs; filterRules?: FilterRules }>(
      '/api/settings',
      { method: 'POST', body: JSON.stringify({ theme }) },
      2500,
    ),
  saveFilterRules: (filterRules: FilterRules) =>
    request<{ ok: boolean; theme: string; greetPrefs?: GreetPrefs; filterRules: FilterRules }>(
      '/api/settings',
      { method: 'POST', body: JSON.stringify({ filterRules }) },
      2500,
    ),
  generateGreeting: (job: JobInput, options?: GreetOptions) => {
    const payload = options && Object.keys(options).length > 0 ? { ...job, options } : job;
    return request<GreetingResult>('/api/greeting', { method: 'POST', body: JSON.stringify(payload) }, 120_000);
  },
  generateReply: (req: ReplyRequest) =>
    request<ReplyResult>('/api/reply', { method: 'POST', body: JSON.stringify(req) }, 120_000),
  updateJobStage: (jobId: string, stage: JobStage) =>
    request<{ ok: boolean; stage: JobStage }>('/api/jobs/stage', {
      method: 'POST',
      body: JSON.stringify({ jobId, stage }),
    }),
  updateJobNote: (jobId: string, note: string) =>
    request<{ ok: boolean }>('/api/jobs/note', { method: 'POST', body: JSON.stringify({ jobId, note }) }),
};
