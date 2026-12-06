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

test('extractResume：分区正文太短时不当成分区', () => {
  installDom(`
    <html><body>
      <div class="resume-section"><h3 class="section-title">工作经历</h3><p>暂无</p></div>
    </body></html>
  `);

  const resume = extractResume();
  assert.deepEqual(resume.sections, []);
});
