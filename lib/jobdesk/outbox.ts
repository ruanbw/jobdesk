import { browser } from 'wxt/browser';

import { api, isPermanentHttpError, type JobInput, type Resume } from '../api.ts';

export type OutboxOp =
  | { kind: 'job'; payload: JobInput; uid?: string; attempts?: number }
  | { kind: 'visit'; payload: { jobId: string; visitedAt: number }; uid?: string; attempts?: number }
  | { kind: 'resume'; payload: Resume; uid?: string; attempts?: number }
  | { kind: 'stage'; payload: { jobId: string; stage: string }; uid?: string; attempts?: number }
  | { kind: 'note'; payload: { jobId: string; note: string }; uid?: string; attempts?: number };

export interface FlushResult {
  sent: number;
  pending: number;
  error?: string;
  /** 本轮因被服务端永久拒绝而丢弃（死信）的条数 */
  dropped?: number;
}

/** 一条操作被 4xx 拒绝满这个次数就丢弃，避免队头毒丸堵死整个队列 */
const MAX_ATTEMPTS = 3;

/** 最近一次同步结果，写进 storage 让面板能显示“为什么没同步上” */
export interface SyncState extends FlushResult {
  at: number;
  ok: boolean;
}

export const SYNC_KEY = 'jobdesk:sync';

const KEY = 'jobdesk:outbox';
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

/** 存储内容不可信（旧版本迁移数据、写坏一半）：逐条校验形状，坏条目丢弃而不是让整个队列砖死。
 *  此前直接断言为 OutboxOp[]，存入非数组后 enqueue/flush 每次都抛错且无法自愈。 */
function isValidOp(value: unknown): value is OutboxOp {
  if (!value || typeof value !== 'object') return false;
  const op = value as { kind?: unknown; payload?: unknown; uid?: unknown; attempts?: unknown };
  if (typeof op.kind !== 'string' || !['job', 'visit', 'resume', 'stage', 'note'].includes(op.kind)) return false;
  if (!op.payload || typeof op.payload !== 'object') return false;
  const payload = op.payload as Record<string, unknown>;
  if (op.kind === 'job' && (typeof payload.id !== 'string' || !payload.id)) return false;
  if (op.kind === 'visit' && (typeof payload.jobId !== 'string' || !payload.jobId)) return false;
  if (op.kind === 'visit' && payload.visitedAt !== undefined && typeof payload.visitedAt !== 'number') return false;
  if (op.kind === 'stage' && (typeof payload.jobId !== 'string' || !payload.jobId || typeof payload.stage !== 'string')) return false;
  if (op.kind === 'note' && (typeof payload.jobId !== 'string' || !payload.jobId || typeof payload.note !== 'string')) return false;
  if (op.uid !== undefined && typeof op.uid !== 'string') return false;
  if (op.attempts !== undefined && (typeof op.attempts !== 'number' || !Number.isFinite(op.attempts))) return false;
  return true;
}

async function read(): Promise<OutboxOp[]> {
  const stored = await browser.storage.local.get(KEY);
  const raw = stored[KEY] as unknown;
  if (!Array.isArray(raw)) return [];
  const valid = raw.filter(isValidOp);
  // 有条目被丢弃时回写干净队列，使损坏状态一次自愈而不是每次重复过滤
  if (valid.length !== raw.length) {
    await write(valid);
  }
  return valid;
}

async function write(ops: OutboxOp[]): Promise<void> {
  // 保留最新的 MAX_OPS 条，而不是截断新入队的记录
  await browser.storage.local.set({ [KEY]: ops.slice(-MAX_OPS) });
}

function opKey(op: OutboxOp): string {
  if (op.kind === 'resume') return 'resume';
  if (op.kind === 'job') return `job:${op.payload.id}`;
  if (op.kind === 'stage') return `stage:${op.payload.jobId}`;
  if (op.kind === 'note') return `note:${op.payload.jobId}`;
  return `visit:${op.payload.jobId}`;
}

/** 入队：同类型同一岗位只留最新一条，离线时不会无限堆积 */
export function enqueue(op: OutboxOp): Promise<void> {
  const stamped: OutboxOp = { ...op, uid: op.uid ?? nextUid() };
  return withStorageLock(async () => {
    const ops = await read();
    const key = opKey(stamped);
    // 同键重入队时保留旧条目的死信计数：否则永久 4xx 的毒丸在被丢弃前被再次访问就重置计数，靠退队尾续命
    const previous = ops.find((item) => opKey(item) === key);
    const merged: OutboxOp =
      previous?.attempts !== undefined && stamped.attempts === undefined
        ? { ...stamped, attempts: previous.attempts }
        : stamped;
    await write([...ops.filter((item) => opKey(item) !== key), merged]);
  });
}

export async function pendingCount(): Promise<number> {
  // 必须走同一把锁：绕锁直读会在 enqueue 写到一半时拿到过期计数
  return withStorageLock(async () => (await read()).length);
}

async function send(op: OutboxOp): Promise<void> {
  if (op.kind === 'job') await api.postJob(op.payload);
  else if (op.kind === 'visit') await api.postVisit(op.payload.jobId, op.payload.visitedAt, op.uid);
  else if (op.kind === 'stage') await api.updateJobStage(op.payload.jobId, op.payload.stage as never);
  else if (op.kind === 'note') await api.updateJobNote(op.payload.jobId, op.payload.note);
  else await api.postResume(op.payload);
}

export function flush(): Promise<FlushResult> {
  if (running) return running;
  running = drainFlush().finally(() => {
    running = null;
  });
  return running;
}

/** 排空循环：flush 进行中又入队的记录不在本轮快照里，返回的 pending 会包含它们；
 *  无 error 时再跑一轮把新入队的也送掉，避免调用方拿着旧结果误报已同步。 */
async function drainFlush(): Promise<FlushResult> {
  let totalSent = 0;
  let totalDropped = 0;
  for (let round = 0; round < 10; round += 1) {
    const result = await runFlush();
    totalSent += result.sent;
    totalDropped += result.dropped ?? 0;
    if (result.error || result.pending === 0) {
      return { sent: totalSent, pending: result.pending, error: result.error, dropped: totalDropped };
    }
  }
  return { sent: totalSent, pending: await pendingCount(), dropped: totalDropped };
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
  if (!snapshot.length) return { sent: 0, pending: 0, dropped: 0 };

  let sent = 0;
  let dropped = 0;
  let error: string | undefined;
  const sentUids = new Set<string>();
  const droppedUids = new Set<string>();
  const attemptUpdates = new Map<string, number>();

  for (const op of snapshot) {
    if (!op) continue;
    try {
      await send(op);
      sent += 1;
      if (op.uid) sentUids.add(op.uid);
    } catch (err) {
      const attempted = (op.attempts ?? 0) + 1;
      if (isPermanentHttpError(err)) {
        if (op.uid) attemptUpdates.set(op.uid, attempted);
        if (attempted >= MAX_ATTEMPTS) {
          // 被服务端永久拒绝的队头毒丸：丢弃它并继续后面的，不要堵死整个队列
          dropped += 1;
          if (op.uid) droppedUids.add(op.uid);
          continue;
        }
        // 还没到丢弃上限：本轮停在这里等下次，但计数已经记下
        error = err instanceof Error ? err.message : String(err);
        break;
      }
      // 网络错误 / 5xx / 429：多半是 app 没起来，第一条失败就停，后面的不用试
      error = err instanceof Error ? err.message : String(err);
      break;
    }
  }

  // 在锁内重新读取最新队列，只删掉本次成功（或已判死信）的记录，并回写失败计数，
  // 避免覆盖并发新入队的数据
  const remaining = await withStorageLock(async () => {
    const latest = await read();
    const next = latest
      .filter((item) => !item.uid || (!sentUids.has(item.uid) && !droppedUids.has(item.uid)))
      .map((item) => {
        const attempts = item.uid ? attemptUpdates.get(item.uid) : undefined;
        return attempts !== undefined && droppedUids.has(item.uid ?? '') === false ? { ...item, attempts } : item;
      });
    if (next.length !== latest.length || attemptUpdates.size > 0) {
      await write(next);
    }
    return next;
  });

  return { sent, pending: remaining.length, error, dropped };
}

export async function enqueueAndFlush(op: OutboxOp): Promise<FlushResult> {
  await enqueue(op);
  return flush();
}

export async function flushAndReport(): Promise<FlushResult> {
  let result = await flush();
  // flush 返回后到写 SyncState 之间若有新条目入队，result.pending 已过时：
  // 复核一次真实待送数量，有积压就按未同步上报，避免面板在最长 1 分钟内误报已同步
  if (!result.error && result.pending === 0) {
    const actual = await pendingCount();
    if (actual > 0) result = { ...result, pending: actual };
  }
  if (result.sent === 0 && result.pending === 0 && !result.error) {
    const stored = await browser.storage.local.get(SYNC_KEY);
    const prev = stored[SYNC_KEY] as SyncState | undefined;
    if (!prev || prev.ok) {
      return result;
    }
  }
  // pending>0（还有没送达的）时不算成功，否则面板会把横幅藏掉、误报已同步
  const state: SyncState = { at: Date.now(), ...result, ok: !result.error && result.pending === 0 };
  await browser.storage.local.set({ [SYNC_KEY]: state });
  return result;
}
