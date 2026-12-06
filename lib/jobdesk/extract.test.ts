import assert from 'node:assert/strict';
import { test } from 'node:test';

import { installDom } from '../../scripts/test-support/dom.ts';
import { diagnose, extractJobInfo } from './extract.ts';

const DETAIL_HTML = `
<html>
  <head><title>高级前端工程师招聘-北京-某某科技-BOSS直聘</title></head>
  <body>
    <div class="job-banner">
      <div class="name"><h1>高级前端工程师</h1></div>
      <div class="info-primary">
        <p>北京·朝阳区·望京　3-5年　本科</p>
        <span class="salary">25-40K·14薪</span>
      </div>
      <div class="job-tags">
        <span>React</span>
        <span>TypeScript</span>
        <span>React</span>
      </div>
    </div>
    <div class="sider-company">
      <div class="company-name">某某科技有限公司</div>
    </div>
    <div class="job-sec">
      <h2>职位描述</h2>
      <div class="job-sec-text">
        岗位职责：<br>1. 负责招聘工作台的前端架构与研发；<br>2. 与后端协作完成数据链路。
      </div>
    </div>
  </body>
</html>`;

test('extractJobInfo：常规详情页各字段都能取到', () => {
  installDom(DETAIL_HTML);

  const info = extractJobInfo();
  assert.equal(info.title, '高级前端工程师');
  assert.equal(info.salary, '25-40K·14薪');
  assert.equal(info.company, '某某科技有限公司');
  // meta 按空白/顿号切分并去重
  assert.deepEqual(info.meta, ['北京·朝阳区·望京', '3-5年', '本科']);
  // tags 去重，保持原顺序
  assert.deepEqual(info.tags, ['React', 'TypeScript']);
  assert.match(info.description, /岗位职责/);
  assert.match(info.description, /前端架构/);
  assert.equal(info.url, 'https://www.zhipin.com/job_detail/abc123.html');
  assert.ok(info.extractedAt > 0);
});

test('extractJobInfo：没有 job-sec-text 时按标题块兜底', () => {
  installDom(`
    <html><body>
      <div class="job-banner"><div class="name"><h1>Go 后端工程师</h1></div></div>
      <div class="job-sec">
        <h3 class="job-sec-title">任职要求</h3>
        <p>熟悉 Go 与分布式系统，能独立完成服务拆分与性能优化，有三年以上线上经验。</p>
      </div>
    </body></html>
  `);

  const info = extractJobInfo();
  assert.equal(info.title, 'Go 后端工程师');
  assert.match(info.description, /熟悉 Go 与分布式系统/);
});

test('extractJobInfo：结构化选择器全落空时退回最大文本块', () => {
  const filler = '岗位职责：负责核心交易链路的设计与实现，持续优化稳定性与研发效率。'.repeat(10);
  installDom(`
    <html><head><title>后端工程师招聘-北京-某某公司-BOSS直聘</title></head><body>
      <nav class="nav">导航栏文字</nav>
      <div class="unknown-container">${filler}</div>
    </body></html>
  `);

  const info = extractJobInfo();
  assert.match(info.description, /核心交易链路/);
  // 标题退回 <title> 的「招聘」前缀
  assert.equal(info.title, '后端工程师');
});

test('diagnose：报告选择器命中数与高频 class', () => {
  installDom(DETAIL_HTML);

  const diag = diagnose();
  assert.equal(diag.url, 'https://www.zhipin.com/job_detail/abc123.html');
  assert.equal(diag.pageTitle, '高级前端工程师招聘-北京-某某科技-BOSS直聘');
  assert.ok(diag.descriptionLength > 0);
  assert.ok(diag.matches.length > 10);

  const salarySelector = diag.matches.find((m) => m.selector === '.job-banner .salary');
  assert.ok(salarySelector, '应当列出 .job-banner .salary 的命中数');
  assert.equal(salarySelector.hits, 1);

  assert.ok(diag.topClasses.length > 0);
  const counts = diag.topClasses.map((c) => c.count);
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a), 'topClasses 应当按出现次数倒序');
  assert.ok(diag.topClasses.some((c) => c.cls === 'job-banner'));
});
