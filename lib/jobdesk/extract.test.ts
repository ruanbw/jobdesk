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

test('extractJobInfo：BOSS 页面标记来源为 boss', () => {
  installDom(DETAIL_HTML);
  assert.equal(extractJobInfo().source, 'boss');
});

const LIEPIN_HTML = `
<html>
  <head>
    <title>Java 开发工程师招聘-上海-某某科技有限公司-猎聘</title>
    <script type="application/ld+json">
      {
        "@type": "JobPosting",
        "title": "Java 开发工程师（结构化）",
        "description": "<p>岗位职责：<br>1. 负责交易系统研发；</p><p>任职要求：<br>1. 五年以上 Java 经验。</p>",
        "hiringOrganization": { "name": "结构化公司" },
        "jobLocation": { "address": { "addressLocality": "上海", "addressRegion": "上海" } },
        "baseSalary": { "value": { "minValue": 30, "maxValue": 50 } },
        "experienceRequirements": "5-10年",
        "educationRequirements": { "credentialCategory": "本科" }
      }
    </script>
  </head>
  <body>
    <div class="job-title-box">
      <h1>Java 开发工程师</h1>
      <span class="job-salary">30-50k·15薪</span>
    </div>
    <div class="job-properties">
      <span class="text">上海·浦东新区</span>
      <span class="text">5-10年</span>
      <span class="text">本科</span>
    </div>
    <div class="company-info">
      <span class="company-name">某某科技有限公司</span>
    </div>
    <div class="job-labels">
      <span>五险一金</span>
      <span>年终奖金</span>
    </div>
    <div class="job-intro-container">
      <div class="paragraph">岗位职责：负责核心交易系统研发与稳定性建设。</div>
      <div class="paragraph">任职要求：五年以上 Java 经验，熟悉分布式系统。</div>
    </div>
  </body>
</html>`;

test('extractJobInfo：猎聘详情页按适配器取字段，并标记来源', () => {
  installDom(LIEPIN_HTML, { url: 'https://www.liepin.com/job/1976078981.shtml' });

  const info = extractJobInfo();
  assert.equal(info.source, 'liepin');
  assert.equal(info.title, 'Java 开发工程师');
  assert.equal(info.salary, '30-50k·15薪');
  assert.equal(info.company, '某某科技有限公司');
  assert.deepEqual(info.meta, ['上海·浦东新区', '5-10年', '本科']);
  assert.deepEqual(info.tags, ['五险一金', '年终奖金']);
  assert.match(info.description, /核心交易系统研发/);
  assert.match(info.description, /五年以上 Java 经验/);
  assert.equal(info.url, 'https://www.liepin.com/job/1976078981.shtml');
});

test('extractJobInfo：猎聘页面 DOM 抓不到时退回 schema.org 结构化数据', () => {
  installDom(
    `<html><head><title>Java 开发工程师招聘-上海-猎聘</title><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Java 开发工程师（结构化）',
      description: '<p>岗位职责：<br>负责支付网关与对账系统。</p><p>任职要求：<br>精通 Java 并发。</p>',
      hiringOrganization: { name: '结构化公司' },
      jobLocation: { address: { addressLocality: '上海' } },
      baseSalary: { value: { minValue: 30000, maxValue: 50000, unitCode: 'MON' } },
      experienceRequirements: '5-10年',
      educationRequirements: { credentialCategory: '本科' },
    })}</script></head><body><div class="unknown">暂无</div></body></html>`,
    { url: 'https://www.liepin.com/a/1940038451.shtml' },
  );

  const info = extractJobInfo();
  assert.equal(info.source, 'liepin');
  assert.equal(info.title, 'Java 开发工程师（结构化）');
  assert.equal(info.company, '结构化公司');
  assert.equal(info.salary, '30K-50K', '结构化薪资应折算成带单位的 K 串，裸数字界面读不懂也筛不了');
  assert.deepEqual(info.meta, ['上海', '5-10年', '本科']);
  assert.match(info.description, /支付网关与对账系统/);
  // <br> 要变成换行而不是把两段粘成一行
  assert.match(info.description, /负责支付网关与对账系统。\n任职要求/);
});

test('extractJobInfo：JSON-LD 描述含越界数值实体时不抛错', () => {
  installDom(
    `<html><head><title>Java 招聘-上海-猎聘</title><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Java 工程师',
      description: '<p>职责&#x110000;测试&#99999999;完成</p>',
      hiringOrganization: { name: '结构化公司' },
    })}</script></head><body></body></html>`,
    { url: 'https://www.liepin.com/a/1940038451.shtml' },
  );
  const info = extractJobInfo();
  assert.equal(info.title, 'Java 工程师');
  assert.match(info.description, /职责.*测试.*完成/);
});

const ZHILIAN_HTML = `
<html>
  <head><title>前端开发工程师招聘_某某科技_智联招聘</title></head>
  <body>
    <div class="summary-plane">
      <div class="summary-plane__title">前端开发工程师</div>
      <span class="summary-plane__salary">20-35K·13薪</span>
      <ul class="summary-plane__info">
        <li>北京·朝阳区</li>
        <li>3-5年</li>
        <li>本科</li>
      </ul>
    </div>
    <div class="company-info">
      <h3 class="company-info__title">某某科技有限公司</h3>
    </div>
    <div class="highlights">
      <span class="welfare__item">五险一金</span>
      <span class="welfare__item">弹性工作</span>
    </div>
    <div class="describtion">
      <div class="describtion__detail-content">
        工作职责：<br>1. 负责招聘工作台前端研发；<br>2. 与后端协作完成数据链路。
      </div>
    </div>
  </body>
</html>`;

test('extractJobInfo：智联详情页按适配器取字段，并标记来源', () => {
  installDom(ZHILIAN_HTML, { url: 'https://www.zhaopin.com/jobdetail/CCL1501502560J40864483714.htm' });

  const info = extractJobInfo();
  assert.equal(info.source, 'zhilian');
  assert.equal(info.title, '前端开发工程师');
  assert.equal(info.salary, '20-35K·13薪');
  assert.equal(info.company, '某某科技有限公司');
  assert.deepEqual(info.meta, ['北京·朝阳区', '3-5年', '本科']);
  assert.deepEqual(info.tags, ['五险一金', '弹性工作']);
  assert.match(info.description, /招聘工作台前端研发/);
});

test('diagnose：带上来源与当前站点的选择器', () => {
  installDom(ZHILIAN_HTML, { url: 'https://www.zhaopin.com/jobdetail/CCL1501502560J40864483714.htm' });

  const diag = diagnose();
  assert.equal(diag.source, 'zhilian');
  assert.ok(diag.matches.some((m) => m.selector === '.summary-plane__salary' && m.hits === 1));
});

// 智联线上真实结构（2026-12 抓自 www.zhaopin.com/jobdetail）：summary-planes__(复数) + company-summary__
const ZHILIAN_LIVE_HTML = `
<html>
  <head><title>前端开发工程师招聘_智联招聘_智联招聘</title></head>
  <body>
    <div class="job-summary">
      <div class="summary-planes">
        <div class="summary-planes__content">
          <div class="summary-planes__top">
            <h1 class="summary-planes__title"><span>前端开发工程师｜AI Coding 方向</span></h1>
          </div>
          <div class="summary-planes__bottom">
            <div class="summary-planes__left">
              <span class="summary-planes__salary">**-**元</span>
              <ul class="summary-planes__info">
                <li><a>北京</a> <span>朝阳区</span></li>
                <li>5-10年</li>
                <li>本科</li>
                <li>招1人</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="company-summary">
      <span class="company-summary__name"><a class="company-summary__name-link">智联招聘</a></span>
    </div>
    <div class="describtion-card">
      <div class="describtion-card__skills">
        <span class="describtion-card__skills-item">CSS</span>
        <span class="describtion-card__skills-item">Vue</span>
      </div>
      <div class="describtion-card__content-wrap">
        工作职责：<br>1. 负责智联招聘核心产品的前端研发；<br>2. 推进前端工程化体系建设。
      </div>
    </div>
  </body>
</html>`;

test('extractJobInfo：智联线上结构（summary-planes__ / company-summary__）', () => {
  installDom(ZHILIAN_LIVE_HTML, { url: 'https://www.zhaopin.com/jobdetail/CCL1501502560J40864483714.htm' });

  const info = extractJobInfo();
  assert.equal(info.source, 'zhilian');
  assert.equal(info.title, '前端开发工程师｜AI Coding 方向');
  assert.equal(info.salary, '**-**元');
  assert.equal(info.company, '智联招聘');
  assert.deepEqual(info.meta, ['北京', '朝阳区', '5-10年', '本科', '招1人']);
  assert.deepEqual(info.tags, ['CSS', 'Vue']);
  assert.match(info.description, /前端工程化体系建设/);
});

// 猎聘客户端渲染页用带哈希前缀的驼峰 class
const LIEPIN_CSR_HTML = `
<html>
  <head><title>Java开发招聘-北京-猎聘</title></head>
  <body>
    <div class="_40108veEPX">
      <div class="_40108ZRrnt jobTitleBox"><div class="ellipsis-1">Java开发工程师</div></div>
      <span class="_40108qjbMk jobSalary">20-30k·14薪</span>
      <span class="_40108KCzFk companyName ellipsis-1">某某科技有限公司</span>
      <div class="job-intro-container"><div class="paragraph">负责交易系统研发与稳定性建设。</div></div>
    </div>
  </body>
</html>`;

test('extractJobInfo：猎聘客户端渲染页（驼峰 class）也能抓到字段', () => {
  installDom(LIEPIN_CSR_HTML, { url: 'https://www.liepin.com/job/1986994767.shtml' });

  const info = extractJobInfo();
  assert.equal(info.source, 'liepin');
  assert.equal(info.title, 'Java开发工程师');
  assert.equal(info.salary, '20-30k·14薪');
  assert.equal(info.company, '某某科技有限公司');
  assert.match(info.description, /交易系统研发/);
});

test('extractJobInfo：首个薪资节点为空时看同选择器的下一个节点，不落到推荐区', () => {
  installDom(`
    <html><body>
      <div class="job-banner">
        <div class="name"><h1>前端工程师</h1></div>
        <span class="salary"></span>
        <span class="salary">33-44K</span>
      </div>
      <div class="recommend"><span class="salary">1-2K</span></div>
    </body></html>
  `);

  const info = extractJobInfo();
  assert.equal(info.salary, '33-44K');
});

test('extractJobInfo：meta 分组选择器都要收，城市与经验/学历不互相丢弃', () => {
  installDom(`
    <html><body>
      <div class="job-banner"><div class="name"><h1>前端工程师</h1></div></div>
      <div class="job-properties">
        <span class="text">上海</span>
        <span>3-5年</span>
        <span>本科</span>
      </div>
    </body></html>
  `, { url: 'https://www.liepin.com/job/123.shtml' });

  const info = extractJobInfo();
  assert.ok(info.meta.includes('上海'));
  assert.ok(info.meta.includes('3-5年'), '经验不应因城市选择器先命中而丢失');
  assert.ok(info.meta.includes('本科'));
});

test('extractJobInfo：&constructor; 实体不能把函数字符串写进描述，异常数值实体不抛错', () => {
  installDom(`
    <html><body>
      <script type="application/ld+json">
      {"@type":"JobPosting","title":"测试工程师","description":"先 &constructor; 再 &toString; 后续","hiringOrganization":{"@type":"Organization","name":"某某公司"}}
      </script>
    </body></html>
  `);

  const info = extractJobInfo('boss');
  assert.doesNotMatch(info.description, /function Object/, '描述里不应出现原型链函数');
  assert.match(info.description, /先/);
});

test('extractJobInfo：<title> 以「招聘」开头时取其后段当标题', () => {
  installDom(`
    <html><head><title>招聘前端工程师-北京-某某公司-BOSS直聘</title></head>
    <body><div class="job-sec-text">岗位职责：负责前端研发与跨团队协作，保障页面性能与稳定性，持续优化用户体验与可访问性。</div></body></html>
  `);

  const info = extractJobInfo();
  assert.equal(info.title, '前端工程师');
});

test('extractJobInfo：JSON-LD @graph 里的 JobPosting 也能取到，数字年薪折算成月薪 K', () => {
  installDom(
    `<html><head><title>Go 招聘-北京-猎聘</title><script type="application/ld+json">${JSON.stringify({
      '@graph': [
        { '@type': 'Organization', name: '图谱公司' },
        {
          '@type': 'JobPosting',
          title: 'Go 后端工程师（图谱）',
          description: '<p>负责网关研发。</p>',
          hiringOrganization: { name: '图谱公司' },
          baseSalary: { value: { minValue: 360000, maxValue: 480000, unitCode: 'YEAR' } },
        },
      ],
    })}</script></head><body><div class="unknown">暂无</div></body></html>`,
    { url: 'https://www.liepin.com/job/555.shtml' },
  );

  const info = extractJobInfo();
  assert.equal(info.title, 'Go 后端工程师（图谱）');
  assert.equal(info.company, '图谱公司');
  assert.equal(info.salary, '30K-40K', '年薪 36-48 万应折算为月薪 30-40K');
  assert.match(info.description, /负责网关研发/);
});

test('extractJobInfo：JSON-LD 数字单值薪资不丢失，无单位小数字不输出裸串', () => {
  installDom(
    `<html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: '测试工程师',
      description: '<p>职责内容。</p>',
      baseSalary: { value: { value: 20000 } },
    })}</script></head><body></body></html>`,
  );
  assert.equal(extractJobInfo('liepin').salary, '20K');

  installDom(
    `<html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: '测试工程师',
      description: '<p>职责内容。</p>',
      baseSalary: { value: { minValue: 20, maxValue: 30 } },
    })}</script></head><body></body></html>`,
  );
  assert.equal(extractJobInfo('liepin').salary, '', '量级不明的裸数字不应回填成薪资');
});

test('extractJobInfo：最大文本块兜底不因 class 子串（photo/list）误杀正文容器', () => {
  const filler = '岗位职责：负责核心交易链路的设计与实现，持续优化稳定性与研发效率。'.repeat(10);
  installDom(`
    <html><head><title>后端工程师招聘-北京-某某公司-BOSS直聘</title></head><body>
      <div class="photoWrap job-description-list">${filler}</div>
    </body></html>
  `);

  const info = extractJobInfo();
  assert.match(info.description, /核心交易链路/);
});
