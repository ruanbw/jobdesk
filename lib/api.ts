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
}

/** 扩展上报岗位时不需要 visits/firstSeen 这些服务端字段 */
export type JobInput = Omit<Job, 'visits' | 'firstSeen' | 'lastSeen'>;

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
const SETTINGS_KEY = 'boss:settings';

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  const value = (stored[SETTINGS_KEY] as Partial<Settings> | undefined) ?? {};
  return { baseUrl: value.baseUrl || DEFAULT_BASE_URL };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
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
  getSettings: () => request<{ theme: string; greetPrefs?: GreetPrefs }>('/api/settings', {}, 2500),
  saveTheme: (theme: string) =>
    request<{ ok: boolean; theme: string; greetPrefs?: GreetPrefs }>(
      '/api/settings',
      { method: 'POST', body: JSON.stringify({ theme }) },
      2500,
    ),
  generateGreeting: (job: JobInput, options?: GreetOptions) => {
    const payload = options && Object.keys(options).length > 0 ? { ...job, options } : job;
    return request<GreetingResult>('/api/greeting', { method: 'POST', body: JSON.stringify(payload) }, 120_000);
  },
  generateReply: (req: ReplyRequest) =>
    request<ReplyResult>('/api/reply', { method: 'POST', body: JSON.stringify(req) }, 120_000),
};
