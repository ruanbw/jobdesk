import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  detectSource,
  isJobDetailUrl,
  jobId,
  normalizeJobSource,
  sourceLabel,
  sourceShort,
} from './sources.ts';

test('detectSource：识别三站域名，未知站点返回 null', () => {
  assert.equal(detectSource('https://www.zhipin.com/web/geek/job'), 'boss');
  assert.equal(detectSource('https://m.zhipin.com/job_detail/a.html'), 'boss');
  assert.equal(detectSource('https://www.liepin.com/zhaopin/?key=go'), 'liepin');
  assert.equal(detectSource('https://m.liepin.com/job/123.shtml'), 'liepin');
  assert.equal(detectSource('https://www.zhaopin.com/jobdetail/CC1.htm'), 'zhilian');
  assert.equal(detectSource('https://sou.zhaopin.com/?kw=go'), 'zhilian');
  assert.equal(detectSource('https://evil.example/job_detail/a.html'), null);
  assert.equal(detectSource('https://notzhipin.com/job_detail/a.html'), null);
  assert.equal(detectSource(undefined), null);
  assert.equal(detectSource(''), null);
});

test('normalizeJobSource：未知值回落到 BOSS（与库里的默认值一致）', () => {
  assert.equal(normalizeJobSource('liepin'), 'liepin');
  assert.equal(normalizeJobSource('  ZHiLian '), 'zhilian');
  assert.equal(normalizeJobSource(''), 'boss');
  assert.equal(normalizeJobSource(undefined), 'boss');
  assert.equal(normalizeJobSource('51job'), 'boss');
});

test('来源名：全称与列表短名', () => {
  assert.equal(sourceLabel('boss'), 'BOSS直聘');
  assert.equal(sourceShort('boss'), 'BOSS');
  assert.equal(sourceLabel('liepin'), '猎聘');
  assert.equal(sourceShort('liepin'), '猎聘');
  assert.equal(sourceLabel('zhilian'), '智联招聘');
  assert.equal(sourceShort('zhilian'), '智联');
  assert.equal(sourceLabel(undefined), 'BOSS直聘');
});

test('jobId：BOSS 沿用历史规则，不破坏已入库数据', () => {
  assert.equal(jobId('https://www.zhipin.com/job_detail/abc123def.html?ka=search_list_1'), 'abc123def.html');
  assert.equal(jobId('https://www.zhipin.com/job_detail/xyz?lid=1#top'), 'xyz');
  assert.equal(jobId('https://www.zhipin.com/job_detail/xyz/'), 'xyz');
});

test('jobId：猎聘请加来源前缀，企业页与猎头页都能取到', () => {
  assert.equal(jobId('https://www.liepin.com/job/1976078981.shtml'), 'liepin-1976078981');
  assert.equal(jobId('https://www.liepin.com/a/1940038451.shtml?pgRef=x'), 'liepin-1940038451');
  assert.equal(jobId('https://m.liepin.com/job/1966159417.shtml?pgRef=c_h5'), 'liepin-1966159417');
});

test('jobId：智联新版与老版详情页都加来源前缀', () => {
  assert.equal(
    jobId('https://www.zhaopin.com/jobdetail/CCL1501502560J40864483714.htm'),
    'zhilian-CCL1501502560J40864483714',
  );
  assert.equal(jobId('https://jobs.zhaopin.com/CC123J456.htm'), 'zhilian-CC123J456');
  // 公司页不能被当成岗位 ID
  assert.equal(
    jobId('https://www.zhaopin.com/companydetail/CZL1501502560.htm'),
    'https://www.zhaopin.com/companydetail/CZL1501502560.htm',
  );
});

test('jobId：取不到时原样返回，不返回空串', () => {
  const url = 'https://www.zhipin.com/web/geek/job?query=go';
  assert.equal(jobId(url), url);
  assert.equal(jobId(''), '');
});

test('isJobDetailUrl：三站详情页都认，列表页与外部站点不认', () => {
  assert.equal(isJobDetailUrl('https://www.zhipin.com/job_detail/abc.html'), true);
  assert.equal(isJobDetailUrl('https://www.zhipin.com/web/geek/job'), false);

  assert.equal(isJobDetailUrl('https://www.liepin.com/job/1976078981.shtml'), true);
  assert.equal(isJobDetailUrl('https://www.liepin.com/a/1940038451.shtml'), true);
  assert.equal(isJobDetailUrl('https://www.liepin.com/zhaopin/?key=go'), false);

  assert.equal(isJobDetailUrl('https://www.zhaopin.com/jobdetail/CCL150.htm'), true);
  assert.equal(isJobDetailUrl('https://jobs.zhaopin.com/CC123J456.htm'), true);
  assert.equal(isJobDetailUrl('https://www.zhaopin.com/jobs/'), false);
  // 公司页是老版岗位页的同形 URL，不能当成岗位详情
  assert.equal(isJobDetailUrl('https://www.zhaopin.com/companydetail/CZL1501502560.htm'), false);

  assert.equal(isJobDetailUrl('https://evil.example/job_detail/abc.html'), false);
  assert.equal(isJobDetailUrl(undefined), false);
  assert.equal(isJobDetailUrl(''), false);
});
