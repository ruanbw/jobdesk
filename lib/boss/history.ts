import type { JobInfo } from './extract.ts';

export interface HistoryEntry extends JobInfo {
  /** 岗位 id，取自 /job_detail/<id>.html */
  id: string;
  visitedAt: number;
  visits: number;
}

export const HISTORY_KEY = 'boss:history';

/** 最多保留 200 条、30 天 */
const MAX_ENTRIES = 200;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function jobId(url: string): string {
  const match = /\/job_detail\/([^/?#]+)/.exec(url);
  return match?.[1] ?? url;
}

function prune(list: HistoryEntry[]): HistoryEntry[] {
  const now = Date.now();
  return list.filter((entry) => now - entry.visitedAt < MAX_AGE_MS).slice(0, MAX_ENTRIES);
}

/** 新快照里抓空的字段，保留上一次抓到的值 */
function mergeJob(previous: HistoryEntry | undefined, job: JobInfo) {
  return {
    ...job,
    title: job.title || previous?.title || '',
    salary: job.salary || previous?.salary || '',
    company: job.company || previous?.company || '',
    description: job.description || previous?.description || '',
    meta: job.meta.length ? job.meta : (previous?.meta ?? []),
    tags: job.tags.length ? job.tags : (previous?.tags ?? []),
  };
}

async function save(list: HistoryEntry[]): Promise<void> {
  await browser.storage.local.set({ [HISTORY_KEY]: prune(list) });
}

export async function getHistory(): Promise<HistoryEntry[]> {
  const stored = await browser.storage.local.get(HISTORY_KEY);
  return prune((stored[HISTORY_KEY] as HistoryEntry[] | undefined) ?? []);
}

/** 打开岗位页时调用：同一条岗位保留最新快照并累加访问次数 */
export async function recordVisit(job: JobInfo): Promise<void> {
  if (!job.url) return;

  const id = jobId(job.url);
  const list = await getHistory();
  const previous = list.find((entry) => entry.id === id);

  const entry: HistoryEntry = {
    ...mergeJob(previous, job),
    id,
    visitedAt: Date.now(),
    visits: (previous?.visits ?? 0) + 1,
  };

  await save([entry, ...list.filter((item) => item.id !== id)]);
}

/** 职位描述异步渲染完成后再补一次快照，不计入访问次数 */
export async function updateSnapshot(job: JobInfo): Promise<void> {
  if (!job.url) return;

  const id = jobId(job.url);
  const list = await getHistory();
  const previous = list.find((entry) => entry.id === id);
  if (!previous) return recordVisit(job);

  const entry: HistoryEntry = { ...mergeJob(previous, job), id, visitedAt: previous.visitedAt, visits: previous.visits };
  await save(list.map((item) => (item.id === id ? entry : item)));
}

export async function removeEntry(id: string): Promise<void> {
  const list = await getHistory();
  await save(list.filter((entry) => entry.id !== id));
}

export async function clearHistory(): Promise<void> {
  await browser.storage.local.remove(HISTORY_KEY);
}
