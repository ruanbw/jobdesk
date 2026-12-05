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

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { baseUrl } = await getSettings();
  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${body}`.trim());
  }
  return (await response.json()) as T;
}

export const api = {
  health: () => request<{ ok: boolean }>('/healthz'),
  listJobs: (limit = 200) => request<{ jobs: Job[] }>(`/api/jobs?limit=${limit}`).then((r) => r.jobs ?? []),
  postJob: (job: JobInput) => request<{ ok: boolean }>('/api/jobs', { method: 'POST', body: JSON.stringify(job) }),
  postVisit: (jobId: string, visitedAt: number) =>
    request<{ ok: boolean }>('/api/visits', { method: 'POST', body: JSON.stringify({ jobId, visitedAt }) }),
  postResume: (resume: Resume) => request<{ ok: boolean }>('/api/resume', { method: 'POST', body: JSON.stringify(resume) }),
  getResume: () => request<{ resume: Resume | null }>('/api/resume').then((r) => r.resume ?? null),
};
