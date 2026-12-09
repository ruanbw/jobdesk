import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyFetchError, describeFetchError, isOfflineError } from './errors.ts';

test('classifyFetchError：HTTP 状态只认开头，正文里的数字不算状态码', () => {
  assert.equal(classifyFetchError('HTTP 401 token mismatch'), 'unauthorized');
  assert.equal(classifyFetchError('HTTP 403 bad origin'), 'forbidden');
  assert.equal(classifyFetchError('HTTP 500 bad job 401 failed'), 'other', '正文 401 不能误判令牌问题');
  assert.equal(classifyFetchError('HTTP 500 job 403 rejected'), 'other');
  assert.equal(classifyFetchError('some job 401 failed'), 'other');
});

test('classifyFetchError：超时/中止归为连接不到（桌面端卡死同处置）', () => {
  assert.equal(classifyFetchError('TimeoutError'), 'offline');
  assert.equal(classifyFetchError('The operation was aborted due to timeout'), 'offline');
  assert.equal(classifyFetchError('AbortError: signal timed out'), 'offline');
  assert.equal(isOfflineError('TimeoutError'), true);
});

test('classifyFetchError：网络基础形态与未知错误', () => {
  assert.equal(classifyFetchError('Failed to fetch'), 'offline');
  assert.equal(classifyFetchError('fetch failed'), 'offline');
  assert.equal(classifyFetchError('HTTP 502 app 没起'), 'other');
  assert.equal(classifyFetchError(''), 'other');
  assert.equal(classifyFetchError(undefined), 'other');
  assert.match(describeFetchError('HTTP 401 x'), /连接令牌不匹配/);
  assert.equal(describeFetchError('HTTP 500 x'), '');
});
