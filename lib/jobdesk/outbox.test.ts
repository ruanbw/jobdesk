import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { browser } from 'wxt/browser';

import { bodyOf, installFetch, jsonResponse, offlineFetch } from '../../scripts/test-support/fetch.ts';
import {
  SYNC_KEY,
  enqueue,
  enqueueAndFlush,
  flush,
  flushAndReport,
  pendingCount,
  type SyncState,
} from './outbox.ts';

const visit = (jobId: string, visitedAt = 1): Parameters<typeof enqueue>[0] => ({
  kind: 'visit',
  payload: { jobId, visitedAt },
});

const job = (id: string) => ({
  kind: 'job' as const,
  payload: {
    id,
    title: `岗位 ${id}`,
    salary: '20-30K',
    company: '某某科技',
    meta: [],
    tags: [],
    description: 'jd',
    url: `https://www.zhipin.com/job_detail/${id}.html`,
  },
});

beforeEach(async () => {
  await browser.storage.local.clear();
});

test('read：存储整体损坏时重置为空队列，不把后续入队/刷新砖死', async () => {
  await browser.storage.local.set({ 'jobdesk:outbox': 'garbage' });
  assert.equal(await pendingCount(), 0);
  await enqueue(visit('j1', 1));
  assert.equal(await pendingCount(), 1);

  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    const result = await flush();
    assert.equal(result.sent, 1);
    assert.equal(await pendingCount(), 0);
  } finally {
    fetchStub.restore();
  }
});

test('read：队列里混入坏条目时逐条丢弃，好条目照常送达', async () => {
  await browser.storage.local.set({
    'jobdesk:outbox': [
      null,
      'junk',
      { kind: 'job' },
      { kind: 'visit', payload: { jobId: 'bad', visitedAt: 'not-a-number' }, uid: 42 },
      { kind: 'visit', payload: { jobId: 'good', visitedAt: 7 }, uid: 'u-good' },
    ],
  });
  assert.equal(await pendingCount(), 1, '只有形状合法的条目应存活');

  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    const result = await flush();
    assert.equal(result.sent, 1);
    assert.equal((bodyOf(fetchStub.calls[0]!) as { jobId: string }).jobId, 'good');
    assert.equal(await pendingCount(), 0);
  } finally {
    fetchStub.restore();
  }
});

test('enqueue：同一岗位的同类操作只留最新一条，不同类型各自排队', async () => {
  await enqueue(visit('j1', 1));
  await enqueue(visit('j2', 1));
  await enqueue(visit('j1', 2)); // 覆盖上一条
  await enqueue(job('j1')); // job 与 visit 是不同的键
  await enqueue({ kind: 'resume', payload: { name: '张三', phone: '', email: '', sections: [], text: '', url: '', syncedAt: 1 } });
  await enqueue({ kind: 'resume', payload: { name: '李四', phone: '', email: '', sections: [], text: '', url: '', syncedAt: 2 } });

  assert.equal(await pendingCount(), 4);

  const stored = await browser.storage.local.get('jobdesk:outbox');
  const ops = stored['jobdesk:outbox'] as { kind: string; payload: { jobId?: string; visitedAt?: number; name?: string } }[];
  const j1Visit = ops.find((op) => op.kind === 'visit' && op.payload.jobId === 'j1');
  assert.equal(j1Visit?.payload.visitedAt, 2, '重复入队应保留最新一次访问时间');
  const resume = ops.find((op) => op.kind === 'resume');
  assert.equal(resume?.payload.name, '李四');
});

test('enqueue：队列上限 300 条，超出时丢最旧的而不是最新的', async () => {
  for (let i = 0; i < 305; i += 1) {
    await enqueue(visit(`job-${i}`));
  }
  assert.equal(await pendingCount(), 300);

  const stored = await browser.storage.local.get('jobdesk:outbox');
  const ops = stored['jobdesk:outbox'] as { payload: { jobId: string } }[];
  assert.equal(ops[0]?.payload.jobId, 'job-5');
  assert.equal(ops[ops.length - 1]?.payload.jobId, 'job-304');
});

test('flush：全部成功后清空队列，并按顺序调用接口', async () => {
  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    await enqueue(visit('j1', 111));
    await enqueue(job('j2'));

    const result = await flush();
    assert.equal(result.sent, 2);
    assert.equal(result.pending, 0);
    assert.equal(result.error, undefined);
    assert.equal(await pendingCount(), 0);

    assert.equal(fetchStub.calls.length, 2);
    assert.match(fetchStub.calls[0]!.url, /\/api\/visits$/);
    // visit 带队列条目 uid 作幂等键：服务端同键只计一次，超时重试不翻倍
    assert.equal((bodyOf(fetchStub.calls[0]!) as { jobId: string }).jobId, 'j1');
    assert.equal((bodyOf(fetchStub.calls[0]!) as { visitedAt: number }).visitedAt, 111);
    assert.ok((bodyOf(fetchStub.calls[0]!) as { clientOpId?: string }).clientOpId, 'visit 应携带 clientOpId');
    assert.match(fetchStub.calls[1]!.url, /\/api\/jobs$/);
    assert.equal((bodyOf(fetchStub.calls[1]!) as { id: string }).id, 'j2');
  } finally {
    fetchStub.restore();
  }
});

test('flush：第一条失败就停，未送达的记录留在队列里等待下次', async () => {
  const failing = installFetch(() => new Response('app 没起', { status: 502 }));
  try {
    await enqueue(visit('j1', 1));
    await enqueue(visit('j2', 1));

    const result = await flush();
    assert.equal(result.sent, 0);
    assert.equal(result.pending, 2);
    assert.match(result.error ?? '', /HTTP 502/);
    assert.equal(failing.calls.length, 1, '第一条失败后不应继续发后面的记录');
  } finally {
    failing.restore();
  }

  const ok = installFetch(() => jsonResponse({ ok: true }));
  try {
    const retry = await flush();
    assert.equal(retry.sent, 2);
    assert.equal(retry.pending, 0);
    assert.equal(retry.error, undefined);
  } finally {
    ok.restore();
  }
});

test('flush：并发调用共用同一次执行', async () => {
  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    await enqueue(visit('j1'));
    const first = flush();
    const second = flush();
    assert.equal(first, second, '第二次调用应复用进行中的 promise');
    assert.equal((await first).sent, 1);
    assert.equal(fetchStub.calls.length, 1);
  } finally {
    fetchStub.restore();
  }
});

test('flush：空队列直接返回 0，不产生请求', async () => {
  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    const empty = await flush();
    assert.equal(empty.sent, 0);
    assert.equal(empty.pending, 0);
    assert.equal(empty.error, undefined);
    assert.equal(fetchStub.calls.length, 0);
  } finally {
    fetchStub.restore();
  }
});

test('enqueueAndFlush：入队后立刻上报', async () => {
  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    const result = await enqueueAndFlush(visit('j9', 5));
    assert.equal(result.sent, 1);
    assert.equal(result.pending, 0);
    assert.equal(result.error, undefined);
  } finally {
    fetchStub.restore();
  }
});

test('flush：队头被 4xx 永久拒绝满 3 次后丢弃死信，后面的记录继续送达', async () => {
  const poisonFirst = installFetch((call) =>
    call.url.endsWith('/api/visits') && (bodyOf(call) as { jobId?: string }).jobId === 'poison'
      ? new Response('bad job', { status: 400 })
      : jsonResponse({ ok: true }),
  );
  try {
    await enqueue(visit('poison', 1));
    await enqueue(visit('good', 1));

    const first = await flush();
    assert.equal(first.dropped ?? 0, 0, '第 1 次 4xx 不丢弃');
    assert.equal(first.pending, 2);

    await flush();
    const third = await flush();
    assert.equal(third.dropped, 1, '第 3 次后应丢弃毒丸');
    assert.equal(third.sent, 1, '丢弃后同一轮继续发送后面的好记录');
    assert.equal(third.pending, 0);
    assert.equal(await pendingCount(), 0);
  } finally {
    poisonFirst.restore();
  }
});

test('flush：401（令牌不符）不计入死信，修好令牌后仍能送达', async () => {
  const unauthorized = installFetch(() => new Response('token mismatch', { status: 401 }));
  try {
    await enqueue(visit('j1', 1));
    await enqueue(visit('j2', 1));

    // 连试三轮（此前是死信丢弃上限）：401 是配置问题不是数据毒丸，一条都不许丢
    for (let round = 0; round < 3; round += 1) {
      const result = await flush();
      assert.equal(result.dropped ?? 0, 0, `第 ${round + 1} 轮 401 不应丢弃`);
      assert.equal(result.pending, 2);
      assert.match(result.error ?? '', /HTTP 401/);
    }
    assert.equal(await pendingCount(), 2);
  } finally {
    unauthorized.restore();
  }

  const ok = installFetch(() => jsonResponse({ ok: true }));
  try {
    const retry = await flush();
    assert.equal(retry.sent, 2, '令牌修好后队列里的记录应全部送达');
    assert.equal(await pendingCount(), 0);
  } finally {
    ok.restore();
  }
});

test('flush：毒丸被重新入队时保留死信计数，仍在第 3 次被丢弃', async () => {
  const poisonFirst = installFetch((call) =>
    call.url.endsWith('/api/visits') && (bodyOf(call) as { jobId?: string }).jobId === 'poison'
      ? new Response('bad job', { status: 400 })
      : jsonResponse({ ok: true }),
  );
  try {
    await enqueue(visit('poison', 1));
    await flush(); // 第 1 次拒绝，attempts=1
    await enqueue(visit('poison', 2)); // SPA 里再次采集同岗位：覆盖 payload，计数不能清零
    const second = await flush();
    assert.equal(second.dropped ?? 0, 0, '第 2 次拒绝不丢弃');
    const third = await flush();
    assert.equal(third.dropped, 1, '第 3 次拒绝应丢弃（计数未被重新入队重置）');
    assert.equal(await pendingCount(), 0);
  } finally {
    poisonFirst.restore();
  }
});

test('enqueue：阶段与备注各自按岗位去重、互不覆盖，离线落袋后恢复补传', async () => {
  await enqueue({ kind: 'note', payload: { jobId: 'j1', note: '旧备注' } });
  await enqueue({ kind: 'stage', payload: { jobId: 'j1', stage: 'applied' } });
  await enqueue({ kind: 'note', payload: { jobId: 'j1', note: '新备注' } });
  assert.equal(await pendingCount(), 2, '备注只留最新一条、阶段独立一条');

  const offline = offlineFetch();
  try {
    const result = await flush();
    assert.equal(result.pending, 2, '桌面端离线时阶段/备注留在队列里而不是丢失');
  } finally {
    offline.restore();
  }

  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    const result = await flush();
    assert.equal(result.sent, 2);
    const urls = fetchStub.calls.map((c) => c.url);
    assert.ok(urls.some((u) => u.endsWith('/api/jobs/stage')));
    assert.ok(urls.some((u) => u.endsWith('/api/jobs/note')));
    assert.equal((bodyOf(fetchStub.calls.find((c) => c.url.endsWith('/api/jobs/note'))!) as { note: string }).note, '新备注');
    assert.equal(await pendingCount(), 0);
  } finally {
    fetchStub.restore();
  }
});

test('flushAndReport：把最近一次同步结果写进 storage 供面板展示', async () => {
  const ok = installFetch(() => jsonResponse({ ok: true }));
  try {
    await enqueue(visit('j1'));
    await flushAndReport();
    const stored = await browser.storage.local.get(SYNC_KEY);
    const state = stored[SYNC_KEY] as SyncState;
    assert.equal(state.ok, true);
    assert.equal(state.sent, 1);
    assert.equal(state.pending, 0);
    assert.ok(state.at > 0);
  } finally {
    ok.restore();
  }

  const offline = offlineFetch();
  try {
    await enqueue(visit('j2'));
    const result = await flushAndReport();
    assert.equal(result.sent, 0);
    const stored = await browser.storage.local.get(SYNC_KEY);
    const state = stored[SYNC_KEY] as SyncState;
    assert.equal(state.ok, false);
    assert.equal(state.pending, 1);
    assert.match(state.error ?? '', /fetch failed/);
  } finally {
    offline.restore();
  }
});
