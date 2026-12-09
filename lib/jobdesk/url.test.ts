import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isJobDetailUrl } from './messages.ts';
import { jobId } from './url.ts';

test('jobId：从详情页 URL 里取岗位 ID', () => {
  assert.equal(jobId('https://www.zhipin.com/job_detail/abc123def.html?ka=search_list_1'), 'abc123def.html');
  assert.equal(jobId('https://www.zhipin.com/job_detail/xyz?lid=1#top'), 'xyz');
  assert.equal(jobId('https://www.zhipin.com/job_detail/xyz/'), 'xyz');
});

test('jobId：取不到时返回空串，不拿整条 URL 当 ID', () => {
  assert.equal(jobId('https://www.zhipin.com/web/geek/job?query=go'), '');
  assert.equal(jobId('https://evil.example/job_detail/abc.html'), '');
  assert.equal(jobId(''), '');
});

test('isJobDetailUrl：只认 zhipin 的详情页', () => {
  assert.equal(isJobDetailUrl('https://www.zhipin.com/job_detail/abc.html'), true);
  assert.equal(isJobDetailUrl('http://www.zhipin.com/job_detail/abc.html'), true);
  assert.equal(isJobDetailUrl('https://m.zhipin.com/job_detail/abc.html'), true);
  assert.equal(isJobDetailUrl('https://www.zhipin.com/web/geek/job'), false);
  assert.equal(isJobDetailUrl('https://evil.example/job_detail/abc.html'), false);
  assert.equal(isJobDetailUrl('https://notzhipin.com/job_detail/abc.html'), false);
  assert.equal(isJobDetailUrl(undefined), false);
  assert.equal(isJobDetailUrl(''), false);
});
