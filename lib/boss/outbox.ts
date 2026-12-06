import { browser } from 'wxt/browser';

import { migrateKey } from '../storage.ts';
import { api, type JobInput, type Resume } from '../api.ts';

export type OutboxOp =
  | { kind: 'job'; payload: JobInput; uid?: string }
  | { kind: 'visit'; payload: { jobId: string; visitedAt: number }; uid?: string }
  | { kind: 'resume'; payload: Resume; uid?: string };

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

export const SYNC_KEY = 'jobdesk:sync';

const KEY = 'jobdesk:outbox';
// 品牌改名前的键：不搬过来，旧版没补传的岗位/简历就永远读不到了
const LEGACY_KEY = 'boss:outbox';
const LEGACY_SYNC_KEY = 'boss:sync';
const MAX_OPS = 300;

// 同一时间只允许一个 flush 在跑，避免重复上报
let running: Promise<FlushResult> | null = null;
// 串行化 outbox 存储读写，防止 enqueue 与 flush 并发丢数据
let storageChain: Promise<unknown> = Promise.resolve();
let opSeq = 0;

function nextUid(): string {
  opSeq += 1;
  return `${Date.now().toString(36)}-${opSeq.toString(36)}`;
}

function withStorageLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = storageChain.then(fn, fn);
  storageChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function read(): Promise<OutboxOp[]> {
  // 一次性把旧键队列搬过来（migrateKey 自身按 key 记忆，重复调用几乎无开销）
  await migrateKey(KEY, LEGACY_KEY);
  const stored = await browser.storage.local.get(KEY);
  return (stored[KEY] as OutboxOp[] | undefined) ?? [];
}

async function write(ops: OutboxOp[]): Promise<void> {
  // 保留最新的 MAX_OPS 条，而不是截断新入队的记录
  await browser.storage.local.set({ [KEY]: ops.slice(-MAX_OPS) });
}

function opKey(op: OutboxOp): string {
  if (op.kind === 'resume') return 'resume';
  if (op.kind === 'job') return `job:${op.payload.id}`;
  return `visit:${op.payload.jobId}`;
}

/** 入队：同类型同一岗位只留最新一条，离线时不会无限堆积 */
export function enqueue(op: OutboxOp): Promise<void> {
  const stamped: OutboxOp = { ...op, uid: op.uid ?? nextUid() };
  return withStorageLock(async () => {
    const ops = await read();
    const key = opKey(stamped);
    await write([...ops.filter((item) => opKey(item) !== key), stamped]);
  });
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
  const snapshot = await withStorageLock(async () => {
    const ops = await read();
    // 给旧版没有 uid 的记录补上标识，确保发送后能精准移除
    let mutated = false;
    const stamped = ops.map((op) => {
      if (op.uid) return op;
      mutated = true;
      return { ...op, uid: nextUid() };
    });
    if (mutated) await write(stamped);
    return stamped;
  });
  if (!snapshot.length) return { sent: 0, pending: 0 };

  let sent = 0;
  let error: string | undefined;
  const sentUids = new Set<string>();

  for (const op of snapshot) {
    if (!op) continue;
    try {
      await send(op);
      sent += 1;
      if (op.uid) sentUids.add(op.uid);
    } catch (err) {
      // 第一条失败就停：多半是 app 没起来，后面的也不用试
      error = err instanceof Error ? err.message : String(err);
      break;
    }
  }

  // 在锁内重新读取最新队列，只删掉本次成功送达的记录，避免覆盖并发新入队的数据
  const remaining = await withStorageLock(async () => {
    const latest = await read();
    const next = sentUids.size > 0 ? latest.filter((item) => !item.uid || !sentUids.has(item.uid)) : latest;
    if (next.length !== latest.length) {
      await write(next);
    }
    return next;
  });

  return { sent, pending: remaining.length, error };
}

export async function enqueueAndFlush(op: OutboxOp): Promise<FlushResult> {
  await enqueue(op);
  return flush();
}

export async function flushAndReport(): Promise<FlushResult> {
  await migrateKey(SYNC_KEY, LEGACY_SYNC_KEY);
  const result = await flush();
  if (result.sent === 0 && result.pending === 0 && !result.error) {
    const stored = await browser.storage.local.get(SYNC_KEY);
    const prev = stored[SYNC_KEY] as SyncState | undefined;
    if (!prev || prev.ok) {
      return result;
    }
  }
  const state: SyncState = { at: Date.now(), ok: !result.error, ...result };
  await browser.storage.local.set({ [SYNC_KEY]: state });
  return result;
}
