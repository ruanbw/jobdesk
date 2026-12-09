import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { browser } from 'wxt/browser';

import { installDom } from '../scripts/test-support/dom.ts';
import { installFetch, jsonResponse, offlineFetch } from '../scripts/test-support/fetch.ts';
import {
  applyTheme,
  hasPendingTheme,
  loadTheme,
  normalizeTheme,
  saveTheme,
  syncThemeFromApp,
  watchThemeChanges,
} from './theme.ts';

beforeEach(async () => {
  await browser.storage.local.clear();
  installDom('<html><body></body></html>');
});

test('normalizeTheme：只认三个值，其余回落到 auto', () => {
  assert.equal(normalizeTheme('dark'), 'dark');
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(normalizeTheme('auto'), 'auto');
  assert.equal(normalizeTheme('neon'), 'auto');
  assert.equal(normalizeTheme(undefined), 'auto');
  assert.equal(normalizeTheme(null), 'auto');
});

test('applyTheme：写进 documentElement 的 data-theme，auto 则移除', () => {
  applyTheme('dark');
  assert.equal(document.documentElement.dataset.theme, 'dark');

  applyTheme('light');
  assert.equal(document.documentElement.dataset.theme, 'light');

  applyTheme('auto');
  assert.equal(document.documentElement.dataset.theme, undefined);
});

test('loadTheme：没存过时是 auto', async () => {
  assert.equal(await loadTheme(), 'auto');
});

test('saveTheme：桌面端离线时记 dirty，但仍立即生效', async () => {
  const offline = offlineFetch();
  try {
    assert.equal(await saveTheme('dark'), false);
  } finally {
    offline.restore();
  }

  assert.equal(await loadTheme(), 'dark');
  assert.equal(document.documentElement.dataset.theme, 'dark');
  assert.equal(await hasPendingTheme(), true);
});

test('saveTheme：桌面端在线时直接推送并清掉 dirty', async () => {
  const fetchStub = installFetch(() => jsonResponse({ ok: true, theme: 'dark' }));
  try {
    assert.equal(await saveTheme('dark'), true);
    const body = JSON.parse(String(fetchStub.calls[0]?.init.body));
    assert.deepEqual(body, { theme: 'dark' });
  } finally {
    fetchStub.restore();
  }
  assert.equal(await hasPendingTheme(), false);
});

test('syncThemeFromApp：有未推送的选择时先补推，不被远端旧值覆盖', async () => {
  const offline = offlineFetch();
  try {
    await saveTheme('light');
  } finally {
    offline.restore();
  }
  assert.equal(await hasPendingTheme(), true);

  const fetchStub = installFetch(() => jsonResponse({ ok: true, theme: 'dark' }));
  try {
    // 远端是 dark，但本地有未推送的 light，最终应保留 light
    assert.equal(await syncThemeFromApp(), 'light');
    assert.equal(await hasPendingTheme(), false);
    assert.equal(fetchStub.calls.length, 1);
    assert.match(fetchStub.calls[0]!.url, /\/api\/settings$/);
    assert.deepEqual(JSON.parse(String(fetchStub.calls[0]!.init.body)), { theme: 'light' });
  } finally {
    fetchStub.restore();
  }
  assert.equal(document.documentElement.dataset.theme, 'light');
});

test('syncThemeFromApp：没有待推送时采用桌面端主题', async () => {
  const fetchStub = installFetch(() => jsonResponse({ ok: true, theme: 'dark' }));
  try {
    assert.equal(await syncThemeFromApp(), 'dark');
  } finally {
    fetchStub.restore();
  }
  assert.equal(await loadTheme(), 'dark');
  assert.equal(document.documentElement.dataset.theme, 'dark');
});

test('syncThemeFromApp：旧桌面端不返回 theme 字段时保留本地主题，不冲成 auto', async () => {
  await browser.storage.local.set({ 'jobdesk:theme': 'dark' });

  const fetchStub = installFetch(() => jsonResponse({ ok: true }));
  try {
    assert.equal(await syncThemeFromApp(), 'dark');
  } finally {
    fetchStub.restore();
  }
  assert.equal(await loadTheme(), 'dark');
});

test('syncThemeFromApp：桌面端不通时保留本地主题', async () => {
  await browser.storage.local.set({ 'jobdesk:theme': 'light' });

  const offline = offlineFetch();
  try {
    assert.equal(await syncThemeFromApp(), 'light');
  } finally {
    offline.restore();
  }
  assert.equal(document.documentElement.dataset.theme, 'light');
});

test('watchThemeChanges：存储变更时应用主题并回调，取消后静默', async () => {
  const seen: string[] = [];
  const stop = watchThemeChanges((theme) => seen.push(theme));

  await browser.storage.local.set({ 'jobdesk:theme': 'dark' });
  assert.deepEqual(seen, ['dark']);
  assert.equal(document.documentElement.dataset.theme, 'dark');

  await browser.storage.local.set({ 'jobdesk:other': 1 });
  assert.deepEqual(seen, ['dark'], '别的键不该触发');

  stop();
  await browser.storage.local.set({ 'jobdesk:theme': 'light' });
  assert.deepEqual(seen, ['dark']);
});
