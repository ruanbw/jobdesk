import assert from 'node:assert/strict';
import { test } from 'node:test';

import { installDom } from '../../scripts/test-support/dom.ts';
import {
  cardJobId,
  currentListAdapter,
  isJobCardLink,
  listAdapter,
  salaryFromText,
  sourceOf,
} from './list-adapter.ts';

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
  // data-job-id 是裸数字，库里存的是带来源前缀的 ID，不补前缀查不到「已看」
  assert.equal(cardJobId(card, listAdapter('https://www.liepin.com/zhaopin/')), 'liepin-8888');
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
  assert.equal(isJobCardLink('https://www.liepin.com/company/123.shtml'), false, '猎聘公司页 .shtml 不是岗位');
  assert.equal(isJobCardLink('https://www.zhaopin.com/jobdetail/CCL150.htm'), true);
  assert.equal(isJobCardLink('https://jobs.zhaopin.com/CC123J456.htm'), true);
  assert.equal(isJobCardLink('https://www.zhaopin.com/companydetail/CZL150.htm'), false);
  assert.equal(isJobCardLink(''), false);
  // 站外宿主不能靠路径子串冒充招聘站详情（此前全网匹配 /job_detail/、只查串里有没有 liepin.com）
  assert.equal(isJobCardLink('https://evil.example/job_detail/abc.html'), false);
  assert.equal(isJobCardLink('https://evil.example/liepin.com/job/123.shtml'), false);
  assert.equal(isJobCardLink('https://www.liepin.com/zhaopin/?from=/job/123.shtml'), false, '查询串子串不算详情页');
});

test('智联列表：线上 .job-card 卡片能识别，卡片内没有岗位链接时 ID 为空', () => {
  installDom(
    `
    <div class="job-card">
      <div class="job-card__title-row">
        <div class="job-card__title-main"><span class="job-card__title-clamp">前端开发工程师</span></div>
        <span class="job-card__salary">20-35K</span>
      </div>
      <div class="job-card__company-row">
        <span class="job-card__company-name">某某科技有限公司</span>
        <span class="job-card__location">北京·朝阳区</span>
      </div>
      <div class="job-card__skill-tags"><span class="job-card__skill-tag">React</span></div>
      <a href="https://www.zhaopin.com/companydetail/CZL123.htm">公司主页</a>
    </div>
  `,
    { url: 'https://www.zhaopin.com/jobs/' },
  );

  const adapter = listAdapter('https://www.zhaopin.com/jobs/');
  const card = document.querySelector<HTMLElement>('.job-card');
  assert.ok(card);
  assert.equal(cardJobId(card, adapter), '');
});

test('猎聘列表：客户端渲染卡的驼峰 class 也能取到字段', () => {
  installDom(
    `
    <div class="_40108OjE3M jobCardPcContainer">
      <div class="_40108ZRrnt jobTitleBox"><div class="ellipsis-1">Java开发</div></div>
      <span class="_40108qjbMk jobSalary">10-20k</span>
      <span class="_40108KCzFk companyName ellipsis-1">某某科技</span>
      <div class="recruiter-info-box"><span class="recruiterName">潘女士</span>2天前在线</div>
      <a href="https://www.liepin.com/job/1976078981.shtml">查看</a>
    </div>
  `,
    { url: 'https://www.liepin.com/zhaopin/?key=java' },
  );

  const adapter = listAdapter('https://www.liepin.com/zhaopin/');
  const card = document.querySelector<HTMLElement>('[class*="jobCardPcContainer"]');
  assert.ok(card);
  assert.equal(cardJobId(card, adapter), 'liepin-1976078981');
  assert.equal(card.querySelector(adapter.title.join(','))?.textContent?.trim(), 'Java开发');
  assert.equal(card.querySelector(adapter.salary.join(','))?.textContent?.trim(), '10-20k');
  assert.equal(card.querySelector(adapter.company.join(','))?.textContent?.trim(), '某某科技');
});

test('salaryFromText：只认短文本里的薪资形态', () => {
  assert.equal(salaryFromText('10-20k'), '10-20k');
  assert.equal(salaryFromText('20-30k·14薪'), '20-30k·14薪');
  assert.equal(salaryFromText('1.5-2万'), '1.5-2万');
  assert.equal(salaryFromText('25K'), '25K');
  assert.equal(salaryFromText('8000-12000元/月'), '8000-12000元/月');
  assert.equal(salaryFromText('20,000-30,000元/月'), '20,000-30,000元/月');
  assert.equal(salaryFromText('8千'), '8千', '单值千应识别');
  assert.equal(salaryFromText('2天前在线'), '');
  assert.equal(salaryFromText('已读'), '');
  assert.equal(salaryFromText(''), '');
  assert.equal(salaryFromText('岗位职责：负责核心交易系统研发与稳定性建设，持续优化性能'), '');
});
