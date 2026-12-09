import assert from 'node:assert/strict';
import { test } from 'node:test';

import { installDom } from '../../scripts/test-support/dom.ts';
import { extractResume, isResumeUrl } from './resume.ts';

const RESUME_HTML = `
<html><body>
  <div class="resume-wrap">
    <div class="user-info">
      <span class="user-name">张三</span>
      <span class="contact">13800000000　zhang.san@example.com</span>
    </div>
    <div class="resume-section">
      <h3 class="section-title">工作经历</h3>
      <div class="section-body">
        <p>某某科技 · 高级前端工程师 · 2021-至今</p>
        <p>负责招聘工作台前端架构，首屏加载从 2.4s 降到 0.9s。</p>
      </div>
    </div>
    <div class="resume-section">
      <h3 class="section-title">教育经历</h3>
      <div class="section-body">
        <p>某某大学 计算机科学与技术 本科 2015-2019</p>
      </div>
    </div>
  </div>
</body></html>`;

test('isResumeUrl：只认在线简历页', () => {
  assert.equal(isResumeUrl('https://www.zhipin.com/web/geek/resume?tab=1'), true);
  assert.equal(isResumeUrl('https://www.zhipin.com/geek/resume'), true);
  assert.equal(isResumeUrl('https://m.zhipin.com/web/geek/resume'), true);
  assert.equal(isResumeUrl('https://www.zhipin.com/web/geek/resumeevil'), false);
  assert.equal(isResumeUrl('https://www.zhipin.com/web/geek/resume-hacks'), false);
  assert.equal(isResumeUrl('https://www.zhipin.com/job_detail/abc.html'), false);
  assert.equal(isResumeUrl('https://evil.example/web/geek/resume'), false);
  assert.equal(isResumeUrl(undefined), false);
});

test('extractResume：抽出姓名、联系方式与分区', () => {
  installDom(RESUME_HTML, { url: 'https://www.zhipin.com/web/geek/resume' });

  const resume = extractResume();
  assert.equal(resume.name, '张三');
  assert.equal(resume.phone, '13800000000');
  assert.equal(resume.email, 'zhang.san@example.com');
  assert.equal(resume.url, 'https://www.zhipin.com/web/geek/resume');
  assert.ok(resume.syncedAt > 0);

  const work = resume.sections.find((s) => s.key === 'work');
  assert.ok(work, '应当识别出工作经历分区');
  assert.equal(work.label, '工作经历');
  assert.match(work.text, /某某科技/);
  assert.match(work.text, /首屏加载/);
  assert.ok(!work.text.includes('工作经历'), '分区正文里不该再出现标题行');

  const education = resume.sections.find((s) => s.key === 'education');
  assert.ok(education, '应当识别出教育经历分区');
  assert.match(education.text, /某某大学/);

  assert.ok(resume.text.includes('某某科技'));
  assert.ok(resume.text.length <= 40_000);
});

test('extractResume：空页面不给假数据', () => {
  installDom('<html><body></body></html>');

  const resume = extractResume();
  assert.equal(resume.name, '');
  assert.equal(resume.phone, '');
  assert.equal(resume.email, '');
  assert.deepEqual(resume.sections, []);
  assert.equal(resume.text, '');
});

test('extractResume：各分区共用一张大卡片时按标题行切分，不把全简历复制进每个分区', () => {
  installDom(`
    <html><body>
      <div class="resume-card">
        <div><h3>工作经历</h3><p>某某科技负责前端架构与性能优化工作内容</p></div>
        <div><h3>项目经历</h3><p>招聘工作台系统重构，独立完成从设计到上线的全流程</p></div>
        <div><h3>教育经历</h3><p>某某大学计算机专业本科毕业，成绩优异表现突出</p></div>
      </div>
    </body></html>
  `, { url: 'https://www.zhipin.com/web/geek/resume' });

  const resume = extractResume();
  const work = resume.sections.find((s) => s.key === 'work');
  const project = resume.sections.find((s) => s.key === 'project');
  const education = resume.sections.find((s) => s.key === 'education');
  assert.ok(work && project && education, '三段都应被识别');
  assert.match(work.text, /某某科技/);
  assert.ok(!work.text.includes('某某大学'), '工作经历里不应混入教育经历');
  assert.ok(!work.text.includes('招聘工作台系统'), '工作经历里不应混入项目经历');
  assert.match(project.text, /招聘工作台系统/);
  assert.ok(!project.text.includes('某某科技'), '项目经历里不应混入工作经历');
  assert.match(education.text, /某某大学/);
});

test('extractResume：长数字串里的假手机号不被截出来', () => {
  installDom(`
    <html><body>
      <div class="resume-wrap">
        <span class="user-name">李四</span>
        <p>订单编号 20241380000000012345 已完成</p>
      </div>
    </body></html>
  `, { url: 'https://www.zhipin.com/web/geek/resume' });

  assert.equal(extractResume().phone, '');
});

test('extractResume：分区正文太短时不当成分区', () => {
  installDom(`
    <html><body>
      <div class="resume-section"><h3 class="section-title">工作经历</h3><p>暂无</p></div>
    </body></html>
  `);

  const resume = extractResume();
  assert.deepEqual(resume.sections, []);
});
