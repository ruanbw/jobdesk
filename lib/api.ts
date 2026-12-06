import {
  DEFAULT_FILTER_RULES,
  normalizeFilterRules,
  type FilterRules,
} from '@/lib/boss/filter.ts';
import { migrateKey } from '@/lib/storage.ts';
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
  level: 'high' | 'medium' | 'low';
  gaps: string[];
  transferable: string[];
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
  /** 重写后仍被判定为「把差距说成经验」的技术词 */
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
}

export const DEFAULT_BASE_URL = 'http://127.0.0.1:7382';
const SETTINGS_KEY = 'jobdesk:settings';
const LEGACY_SETTINGS_KEY = 'boss:settings';
const FILTER_RULES_KEY = 'jobdesk:filterRules';
const LEGACY_FILTER_RULES_KEY = 'boss:filterRules';

export async function getSettings(): Promise<Settings> {
  await migrateKey(SETTINGS_KEY, LEGACY_SETTINGS_KEY);
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  const value = (stored[SETTINGS_KEY] as Partial<Settings> | undefined) ?? {};
  return { baseUrl: value.baseUrl || DEFAULT_BASE_URL };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function loadCachedFilterRules(): Promise<FilterRules> {
  await migrateKey(FILTER_RULES_KEY, LEGACY_FILTER_RULES_KEY);
  const stored = await browser.storage.local.get(FILTER_RULES_KEY);
  const value = stored[FILTER_RULES_KEY] as Partial<FilterRules> | undefined;
  return normalizeFilterRules(value);
}

export async function saveCachedFilterRules(rules: Partial<FilterRules>): Promise<FilterRules> {
  const normalized = normalizeFilterRules(rules);
  await browser.storage.local.set({ [FILTER_RULES_KEY]: normalized });
  return normalized;
}

/** 优先从 JobDesk 桌面端拉取最新排雷规则并写入本地缓存；桌面端离线时优雅降级到本地缓存 */
export async function syncFilterRulesFromApp(): Promise<{ rules: FilterRules; online: boolean }> {
  try {
    const remote = await api.getSettings();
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

/** 保存排雷规则：先写本地缓存兜底，再尝试同步至 JobDesk 桌面端 */
export async function saveFilterRules(rules: FilterRules): Promise<{ rules: FilterRules; synced: boolean }> {
  const normalized = await saveCachedFilterRules(rules);
  try {
    const res = await api.saveFilterRules(normalized);
    const saved = res.filterRules ? await saveCachedFilterRules(res.filterRules) : normalized;
    return { rules: saved, synced: true };
  } catch {
    return { rules: normalized, synced: false };
  }
}

/** 监听扩展其他页面对排雷规则的修改，保持列表页与选项页实时同步 */
export function watchFilterRulesChanges(onChange: (rules: FilterRules) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local' || !changes[FILTER_RULES_KEY]) return;
    const next = normalizeFilterRules(changes[FILTER_RULES_KEY].newValue as Partial<FilterRules> | undefined);
    onChange(next);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 5000, baseUrlOverride?: string): Promise<T> {
  const baseUrl = baseUrlOverride ?? (await getSettings()).baseUrl;
  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${body}`.trim());
  }
  return (await response.json()) as T;
}

export const api = {
  health: (baseUrl?: string) => request<{ ok: boolean }>('/healthz', {}, 5000, baseUrl),
  listJobs: (limit = 200) => request<{ jobs: Job[] }>(`/api/jobs?limit=${limit}`).then((r) => r.jobs ?? []),
  postJob: (job: JobInput) => request<{ ok: boolean }>('/api/jobs', { method: 'POST', body: JSON.stringify(job) }),
  postVisit: (jobId: string, visitedAt: number) =>
    request<{ ok: boolean }>('/api/visits', { method: 'POST', body: JSON.stringify({ jobId, visitedAt }) }),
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
