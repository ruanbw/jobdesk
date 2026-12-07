import assert from 'node:assert/strict';
import { test } from 'node:test';

import { installDom } from '../../scripts/test-support/dom.ts';
import { cardJobId, currentListAdapter, isJobCardLink, listAdapter, sourceOf } from './list-adapter.ts';

test('listAdapter：按站点选卡片规则', () => {
  assert.equal(listAdapter('https://www.zhipin.com/web/geek/job').linkSelector, 'a[href*="/job_detail/"]');
  assert.equal(listAdapter('https://www.liepin.com/zhaopin/?key=go').linkSelector, 'a[href*=".shtml"]');
  assert.match(listAdapter('https://www.zhaopin.com/jobs/').linkSelector, /jobdetail/);
  // 未知站点按 BOSS 处理，不抛错
  assert.equal(listAdapter('https://example.com/').linkSelector, 'a[href*="/job_detail/"]');
  assert.equal(listAdapter(undefined).linkSelector, 'a[href*="/job_detail/"]');
});

test('sourceOf：识别当前页面来源', () => {
  assert.equal(sourceOf('https://www.liepin.com/zhaopin/'), 'liepin');
  assert.equal(sourceOf('https://sou.zhaopin.com/?kw=go'), 'zhilian');
});

test('currentListAdapter：跟随 location 切换来源', () => {
  installDom('<html><body></body></html>', { url: 'https://www.liepin.com/zhaopin/?key=go' });
  assert.equal(currentListAdapter().linkSelector, 'a[href*=".shtml"]');

  installDom('<html><body></body></html>', { url: 'https://www.zhipin.com/web/geek/job' });
  assert.equal(currentListAdapter().linkSelector, 'a[href*="/job_detail/"]');
});

test('cardJobId：优先取详情链接里的 ID，猎聘加来源前缀', () => {
  installDom(`
    <div class="job-card-box">
      <a class="job-title" href="https://www.liepin.com/job/1976078981.shtml">Java 开发工程师</a>
    </div>
  `);
  const card = document.querySelector<HTMLElement>('.job-card-box');
  assert.ok(card);
  assert.equal(cardJobId(card, listAdapter('https://www.liepin.com/zhaopin/')), 'liepin-1976078981');
});

test('cardJobId：没有链接时退回 data-* 属性', () => {
  installDom(`
    <div class="job-card-box" data-job-id="8888">
      <span class="job-title">前端开发工程师</span>
    </div>
  `);
  const card = document.querySelector<HTMLElement>('.job-card-box');
  assert.ok(card);
  assert.equal(cardJobId(card, listAdapter('https://www.liepin.com/zhaopin/')), '8888');
});

test('cardJobId：智联新版详情链接', () => {
  installDom(
    `
    <div class="joblist-box__item">
      <a class="jobinfo__name" href="/jobdetail/CCL1501502560J40864483714.htm">前端开发工程师</a>
    </div>
  `,
    { url: 'https://www.zhaopin.com/jobs/' },
  );
  const card = document.querySelector<HTMLElement>('.joblist-box__item');
  assert.ok(card);
  assert.equal(cardJobId(card, listAdapter('https://www.zhaopin.com/jobs/')), 'zhilian-CCL1501502560J40864483714');
});

test('isJobCardLink：只认三站详情页链接', () => {
  assert.equal(isJobCardLink('https://www.zhipin.com/job_detail/abc.html'), true);
  assert.equal(isJobCardLink('/job_detail/abc.html'), true);
  assert.equal(isJobCardLink('https://www.liepin.com/job/1976078981.shtml'), true);
  assert.equal(isJobCardLink('https://www.liepin.com/company/123/'), false);
  assert.equal(isJobCardLink('https://www.zhaopin.com/jobdetail/CCL150.htm'), true);
  assert.equal(isJobCardLink('https://jobs.zhaopin.com/CC123J456.htm'), true);
  assert.equal(isJobCardLink('https://www.zhaopin.com/companydetail/CZL150.htm'), false);
  assert.equal(isJobCardLink(''), false);
});
