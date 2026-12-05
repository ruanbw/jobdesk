import { api, type JobInput, type Resume } from '../api.ts';

export type OutboxOp =
  | { kind: 'job'; payload: JobInput }
  | { kind: 'visit'; payload: { jobId: string; visitedAt: number } }
  | { kind: 'resume'; payload: Resume };

export interface FlushResult {
  sent: number;
  pending: number;
  error?: string;
}

/** 最近一次同步结果，写进 storage 让面板能显示“为什么没同步上” */
export interface SyncState extends FlushResult {
  at: number;
  ok: boolean;
}

export const SYNC_KEY = 'boss:sync';

const KEY = 'boss:outbox';
const MAX_OPS = 300;

// 同一时间只允许一个 flush 在跑，避免重复上报
let running: Promise<FlushResult> | null = null;

async function read(): Promise<OutboxOp[]> {
  const stored = await browser.storage.local.get(KEY);
  return (stored[KEY] as OutboxOp[] | undefined) ?? [];
}

async function write(ops: OutboxOp[]): Promise<void> {
  await browser.storage.local.set({ [KEY]: ops.slice(0, MAX_OPS) });
}

function opKey(op: OutboxOp): string {
  if (op.kind === 'resume') return 'resume';
  if (op.kind === 'job') return `job:${op.payload.id}`;
  return `visit:${op.payload.jobId}`;
}

/** 入队：同类型同一岗位只留最新一条，离线时不会无限堆积 */
export async function enqueue(op: OutboxOp): Promise<void> {
  const ops = await read();
  const key = opKey(op);
  await write([...ops.filter((item) => opKey(item) !== key), op]);
}

export async function pendingCount(): Promise<number> {
  return (await read()).length;
}

async function send(op: OutboxOp): Promise<void> {
  if (op.kind === 'job') await api.postJob(op.payload);
  else if (op.kind === 'visit') await api.postVisit(op.payload.jobId, op.payload.visitedAt);
  else await api.postResume(op.payload);
}

export function flush(): Promise<FlushResult> {
  if (running) return running;
  running = runFlush().finally(() => {
    running = null;
  });
  return running;
}

async function runFlush(): Promise<FlushResult> {
  const ops = await read();
  if (!ops.length) return { sent: 0, pending: 0 };

  let sent = 0;
  let error: string | undefined;
  const remaining: OutboxOp[] = [];

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op) continue;
    try {
      await send(op);
      sent += 1;
    } catch (err) {
      // 第一条失败就停：多半是 app 没起来，后面的也不用试
      error = err instanceof Error ? err.message : String(err);
      remaining.push(...ops.slice(i));
      break;
    }
  }

  await write(remaining);
  return { sent, pending: remaining.length, error };
}

/** 入队后立刻尝试同步一次 */
export async function enqueueAndFlush(op: OutboxOp): Promise<FlushResult> {
  await enqueue(op);
  return flush();
}

/** flush 并把结果落盘，供面板展示 */
export async function flushAndReport(): Promise<FlushResult> {
  const result = await flush();
  const state: SyncState = { at: Date.now(), ok: !result.error, ...result };
  await browser.storage.local.set({ [SYNC_KEY]: state });
  return result;
}
