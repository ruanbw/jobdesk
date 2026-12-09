import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_MIN_SALARY_K,
  evaluateJobCard,
  isInactiveHR,
  normalizeFilterRules,
  parseSalaryRangeK,
} from './filter.ts';

const range = (min: number, max: number) => ({ min, max });

test('薪资区间：K 与千', () => {
  assert.deepEqual(parseSalaryRangeK('20-35K'), range(20, 35));
  assert.deepEqual(parseSalaryRangeK('20-35K·13薪'), range(20, 35));
  assert.deepEqual(parseSalaryRangeK('8-12千'), range(8, 12));
});

test('薪资区间：万（整万与带小数）', () => {
  assert.deepEqual(parseSalaryRangeK('1.5-2万'), range(15, 20));
  assert.deepEqual(parseSalaryRangeK('2-3万'), range(20, 30));
});

test('薪资区间：跨单位 8千-1.2万', () => {
  // 修复前会落到 wanRange，把「8千」的 8 当成 8 万，得出 12-80K
  assert.deepEqual(parseSalaryRangeK('8千-1.2万'), range(8, 12));
  assert.deepEqual(parseSalaryRangeK('6千-1.5万'), range(6, 15));
  assert.deepEqual(parseSalaryRangeK('8千 - 1.2万'), range(8, 12));
});

test('薪资区间：元/月', () => {
  assert.deepEqual(parseSalaryRangeK('8000-12000元/月'), range(8, 12));
  assert.deepEqual(parseSalaryRangeK('20,000-30,000元/月'), range(20, 30), '千分位写法应能解析');
});

test('薪资区间：跨单位、裸数字、复合与单值千', () => {
  assert.deepEqual(parseSalaryRangeK('10K-1.5万'), range(10, 15), 'K-万跨单位上限应折算（此前取错为左值）');
  assert.deepEqual(parseSalaryRangeK('1万-20K'), range(10, 20));
  assert.deepEqual(parseSalaryRangeK('8千-1.2万'), range(8, 12));
  assert.deepEqual(parseSalaryRangeK('8000-12000'), range(8, 12), '裸数字区间按元折算');
  assert.deepEqual(parseSalaryRangeK('8千'), range(8, 8), '单值千应解析（此前返回 null）');
  assert.deepEqual(parseSalaryRangeK('2万5千'), range(25, 25), '复合写法 2万5千 = 25K');
  assert.deepEqual(parseSalaryRangeK('20-30K'), range(20, 30), '左侧缺单位继承右侧');
  assert.deepEqual(parseSalaryRangeK('20-30K·13薪'), range(20, 30), '「13薪」不应被当成区间端点');
});

test('薪资区间：单值与开放下限', () => {
  assert.deepEqual(parseSalaryRangeK('1.5万'), range(15, 15), '单值万应解析（此前返回 null）');
  assert.deepEqual(parseSalaryRangeK('10K以上'), { min: 10, max: Infinity }, '「10K以上」是下限，上限不应被当成 10K');
  // 开放下限在门槛之上时不应被误标低薪
  const rules = normalizeFilterRules({ enabled: true, minSalaryK: 15 });
  const flagged = evaluateJobCard(
    { title: 'Java 开发', company: '某公司', salary: '10K以上', tags: [], hrActive: '刚刚活跃' },
    rules,
  );
  assert.deepEqual(flagged.reasons, []);
});

test('薪资区间：非月薪与面议不解析', () => {
  for (const text of ['面议', '200-300元/天', '30元/时', '日结 200', '年薪 30万', '20-30万/年', '']) {
    assert.equal(parseSalaryRangeK(text), null, text);
  }
});

test('低活跃 HR：活跃优先于不活跃', () => {
  for (const text of ['刚刚活跃', '今日活跃', '3分钟前活跃', '本月活跃', '在线']) {
    assert.equal(isInactiveHR(text), null, text);
  }
  for (const text of ['半年前活跃', '近半年活跃', '3个月前活跃', '7个月内活跃']) {
    assert.notEqual(isInactiveHR(text), null, text);
  }
  // 整节点文本同时含泛化活跃短语（刚刚在线）与长期未活跃短语时，后者应生效
  assert.notEqual(isInactiveHR('半年内活跃 刚刚在线'), null);
});

test('规则归一化：去空去重', () => {
  const rules = normalizeFilterRules({
    excludeKeywords: [' 外包 ', '外包', '', '驻场'],
  });
  assert.deepEqual(rules.excludeKeywords, ['外包', '驻场']);
});

test('规则归一化：最低薪资上下界都夹住', () => {
  // 只夹下界时，手填 5000 会让所有正常岗位都被判「薪资过低」
  assert.equal(normalizeFilterRules({ minSalaryK: 5000 }).minSalaryK, MAX_MIN_SALARY_K);
  assert.equal(normalizeFilterRules({ minSalaryK: -3 }).minSalaryK, 0);
  assert.equal(normalizeFilterRules({ minSalaryK: 20 }).minSalaryK, 20);
});

test('岗位评估：薪资不达标会标出原因', () => {
  const rules = normalizeFilterRules({ enabled: true, minSalaryK: 20 });
  const flagged = evaluateJobCard(
    { title: 'Java 开发', company: '某公司', salary: '12-15K', tags: [], hrActive: '刚刚活跃' },
    rules,
  );
  assert.ok(flagged.reasons.length > 0, '低于期望薪资应被标出');

  const ok = evaluateJobCard(
    { title: 'Java 开发', company: '某公司', salary: '25-35K', tags: [], hrActive: '刚刚活跃' },
    rules,
  );
  assert.deepEqual(ok.reasons, []);
});
