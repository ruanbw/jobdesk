import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { browser } from 'wxt/browser';

import { bodyOf, installFetch, jsonResponse, offlineFetch, textResponse } from '../scripts/test-support/fetch.ts';
import {
  DEFAULT_BASE_URL,
  api,
  getSettings,
  hasPendingFilterRules,
  isPermanentHttpError,
  loadCachedFilterRules,
  saveCachedFilterRules,
  saveFilterRules,
  saveSettings,
  syncFilterRulesFromApp,
  normalizeBaseUrl,
  watchFilterRulesChanges,
  type Settings,
} from './api.ts';

beforeEach(async () => {
  await browser.storage.local.clear();
});

test('getSettings：没配置时回默认本地地址，保存后能读回', async () => {
  assert.deepEqual(await getSettings(), { baseUrl: DEFAULT_BASE_URL, token: '' });

  const custom: Settings = { baseUrl: 'http://127.0.0.1:9000', token: 'abc123' };
  await saveSettings(custom);
  assert.deepEqual(await getSettings(), custom);

  // 空 baseUrl 视为未配置，不能让请求打到相对路径
  await saveSettings({ baseUrl: '' });
  assert.deepEqual(await getSettings(), { baseUrl: DEFAULT_BASE_URL, token: '' });
});

test('getSettings：存储被写坏（非字符串字段）时回落默认，不让后续请求全抛错', async () => {
  await browser.storage.local.set({ 'jobdesk:settings': { baseUrl: 123, token: { bad: true } } });
  assert.deepEqual(await getSettings(), { baseUrl: DEFAULT_BASE_URL, token: '' });

  await browser.storage.local.set({ 'jobdesk:settings': { baseUrl: 'https://evil.example', token: 'tok' } });
  const settings = await getSettings();
  assert.equal(settings.baseUrl, DEFAULT_BASE_URL, '非回环地址应回落默认');
  assert.equal(settings.token, 'tok');
});

test('normalizeBaseUrl：只接受无凭据/路径/查询的回环 HTTP 地址', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:7382'), 'http://127.0.0.1:7382');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:7382/'), 'http://127.0.0.1:7382');
  assert.equal(normalizeBaseUrl('http://localhost:9000'), 'http://localhost:9000');
  assert.equal(normalizeBaseUrl('http://[::1]:7382'), 'http://[::1]:7382');
  assert.equal(normalizeBaseUrl('https://127.0.0.1:7382'), null, 'https 不在清单权限内');
  assert.equal(normalizeBaseUrl('http://192.168.1.5:7382'), null);
  assert.equal(normalizeBaseUrl('http://jobdesk.example:7382'), null);
  assert.equal(normalizeBaseUrl('http://user:pass@127.0.0.1:7382'), null);
  assert.equal(normalizeBaseUrl('http://127.0.0.1:7382/foo'), 'http://127.0.0.1:7382', '只保留 origin');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:7382/foo?x=1'), null, '带查询的基址直接拒绝');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:7382?x=1'), null);
  assert.equal(normalizeBaseUrl(123), null);
  assert.equal(normalizeBaseUrl(''), null);
  assert.equal(normalizeBaseUrl('not a url'), null);
});

test('request：2xx 空体与非 JSON 按成功处理，不误判离线', async () => {
  const empty = installFetch(() => new Response(null, { status: 200 }));
  try {
    assert.deepEqual(await api.health(), {});
  } finally {
    empty.restore();
  }
  const plain = installFetch(() => textResponse('ok'));
  try {
    assert.deepEqual(await api.listJobs(), [], '非 JSON 成功体转 {} 后走 ?? [] 兜底');
  } finally {
    plain.restore();
  }
});

test('request：配了连接令牌时带 Authorization 头', async () => {
  await saveSettings({ baseUrl: DEFAULT_BASE_URL, token: 'tok-123' });
  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    await api.health();
    const headers = fetchStub.calls[0]?.init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer tok-123');
  } finally {
    fetchStub.restore();
  }
});

test('request：去掉 baseUrl 末尾斜杠、带上 JSON 头，并把非 2xx 变成错误', async () => {
  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    assert.deepEqual(await api.health('http://127.0.0.1:7382/'), { ok: true });
    assert.equal(fetchStub.calls.length, 1);
    assert.equal(fetchStub.calls[0]?.url, 'http://127.0.0.1:7382/healthz');
    const headers = fetchStub.calls[0]?.init.headers as Record<string, string>;
    assert.equal(headers['Content-Type'], 'application/json');
  } finally {
    fetchStub.restore();
  }

  const failing = installFetch(() => textResponse('boom', 500));
  try {
    await assert.rejects(() => api.listJobs(10), /HTTP 500 boom/);
  } finally {
    failing.restore();
  }
});

test('isPermanentHttpError：只有数据校验类 4xx 算永久错误，令牌/版本类不算', () => {
  const errWithStatus = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
  // 数据本身的问题：重试也不会变，可以计次丢弃
  for (const status of [400, 409, 410, 413, 422]) {
    assert.equal(isPermanentHttpError(errWithStatus(status)), true, `HTTP ${status} 应为永久错误`);
  }
  // 令牌不符 / 来源被拒 / 桌面端版本不符：修复后同一条数据仍应送达，不能计入死信丢弃
  for (const status of [401, 403, 404, 405, 408, 429]) {
    assert.equal(isPermanentHttpError(errWithStatus(status)), false, `HTTP ${status} 不应为永久错误`);
  }
  for (const status of [200, 500, 502]) {
    assert.equal(isPermanentHttpError(errWithStatus(status)), false, `HTTP ${status} 不应为永久错误`);
  }
  assert.equal(isPermanentHttpError(new Error('Failed to fetch')), false);
  assert.equal(isPermanentHttpError(undefined), false);
});

test('api.postJob / postVisit / postResume：上报体形状正确', async () => {
  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    await api.postJob({
      id: 'j1',
      title: '前端工程师',
      salary: '20-30K',
      company: '某某科技',
      meta: [],
      tags: [],
      description: 'jd',
      url: 'https://www.zhipin.com/job_detail/j1.html',
    });
    assert.equal(fetchStub.calls[0]?.url, `${DEFAULT_BASE_URL}/api/jobs`);
    assert.equal(fetchStub.calls[0]?.init.method, 'POST');
    assert.equal((bodyOf(fetchStub.calls[0]!) as { id: string }).id, 'j1');

    await api.postVisit('j1', 1700000000000);
    assert.equal(fetchStub.calls[1]?.url, `${DEFAULT_BASE_URL}/api/visits`);
    assert.deepEqual(bodyOf(fetchStub.calls[1]!), { jobId: 'j1', visitedAt: 1700000000000 });

    // 带幂等键时随身上报（超时丢响应重试时服务端据此去重，不重复计数）
    await api.postVisit('j1', 1700000000000, 'op-uid-1');
    assert.deepEqual(bodyOf(fetchStub.calls[2]!), { jobId: 'j1', visitedAt: 1700000000000, clientOpId: 'op-uid-1' });

    await api.postResume({
      name: '张三',
      phone: '',
      email: '',
      sections: [],
      text: '简历',
      url: 'https://www.zhipin.com/web/geek/resume',
      syncedAt: 1,
    });
    assert.equal(fetchStub.calls[2]?.url, `${DEFAULT_BASE_URL}/api/resume`);
    assert.equal((bodyOf(fetchStub.calls[2]!) as { name: string }).name, '张三');
  } finally {
    fetchStub.restore();
  }
});

test('缓存的筛选规则：读的时候归一化，写的时候返回归一化结果', async () => {
  assert.deepEqual(await loadCachedFilterRules(), await saveCachedFilterRules({}));

  const saved = await saveCachedFilterRules({ minSalaryK: 9999, excludeCompanies: ['  外包 ', '外包', ''] });
  assert.notEqual(saved.minSalaryK, 9999, '越界的薪资下限应被夹住');
  assert.deepEqual(saved.excludeCompanies, ['外包']);
  assert.deepEqual(await loadCachedFilterRules(), saved);
});

test('saveFilterRules：桌面端离线时记 dirty，恢复后由 sync 补推', async () => {
  const offline = offlineFetch();
  try {
    const result = await saveFilterRules({ ...(await loadCachedFilterRules()), enabled: true });
    assert.equal(result.synced, false);
    assert.equal(result.rules.enabled, true);
    assert.equal(await hasPendingFilterRules(), true);
  } finally {
    offline.restore();
  }

  const fetchStub = installFetch(() => jsonResponse({ ok: true, theme: 'auto', filterRules: { enabled: true } }));
  try {
    const synced = await syncFilterRulesFromApp();
    assert.equal(synced.online, true);
    assert.equal(synced.rules.enabled, true);
    assert.equal(await hasPendingFilterRules(), false);
  } finally {
    fetchStub.restore();
  }
});

test('syncFilterRulesFromApp：在线时以桌面端规则为准并写回本地', async () => {
  const fetchStub = installFetch(() => jsonResponse({ theme: 'auto', filterRules: { enabled: true, minSalaryK: 20 } }));
  try {
    const result = await syncFilterRulesFromApp();
    assert.equal(result.online, true);
    assert.equal(result.rules.minSalaryK, 20);
    assert.equal(result.rules.enabled, true);
    assert.equal((await loadCachedFilterRules()).minSalaryK, 20);
  } finally {
    fetchStub.restore();
  }
});

test('syncFilterRulesFromApp：离线时回本地缓存', async () => {
  await saveCachedFilterRules({ enabled: true, minSalaryK: 12 });

  const offline = offlineFetch();
  try {
    const result = await syncFilterRulesFromApp();
    assert.equal(result.online, false);
    assert.equal(result.rules.minSalaryK, 12);
  } finally {
    offline.restore();
  }
});

test('watchFilterRulesChanges：变更时回调归一化后的规则，取消订阅后不再触发', async () => {
  const seen: unknown[] = [];
  const stop = watchFilterRulesChanges((rules) => seen.push(rules));

  await browser.storage.local.set({ 'jobdesk:filterRules': { enabled: true, minSalaryK: 18 } });
  assert.equal(seen.length, 1);
  assert.equal((seen[0] as { minSalaryK: number }).minSalaryK, 18);

  // 别的键不该触发
  await browser.storage.local.set({ 'jobdesk:theme': 'dark' });
  assert.equal(seen.length, 1);

  stop();
  await browser.storage.local.set({ 'jobdesk:filterRules': { enabled: false } });
  assert.equal(seen.length, 1);
});
