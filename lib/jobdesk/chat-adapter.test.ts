import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chatAdapter } from './chat-adapter.ts';

test('chatAdapter：按站点返回不同的输入框与消息选择器', () => {
  const boss = chatAdapter('https://www.zhipin.com/web/geek/chat');
  const liepin = chatAdapter('https://www.liepin.com/im/');
  const zhilian = chatAdapter('https://www.zhaopin.com/im/');

  assert.notEqual(boss.sendButtonSelectors, liepin.sendButtonSelectors);
  assert.notEqual(liepin.messageItemSelectors, zhilian.messageItemSelectors);
  assert.equal(boss.jobHeader.linkSelector, 'a[href*="/job_detail/"]');
  assert.equal(liepin.jobHeader.linkSelector, 'a[href*=".shtml"]');
  assert.match(zhilian.jobHeader.linkSelector, /jobdetail/);
});

test('chatAdapter：未知站点按 BOSS 处理', () => {
  assert.equal(chatAdapter('https://example.com/chat'), chatAdapter('https://www.zhipin.com/'));
  assert.equal(chatAdapter(undefined).editorSelector, '[contenteditable="true"], textarea');
});

test('消息方向判别：三站的「我方」class 都能认出来', () => {
  const cases: [string, string][] = [
    ['https://www.zhipin.com/web/geek/chat', 'item-myself'],
    ['https://www.liepin.com/im/', 'im-message-item message-mine'],
    ['https://www.zhaopin.com/im/', 'message-item message-right'],
  ];
  for (const [url, cls] of cases) {
    assert.equal(chatAdapter(url).selfClassRe.test(cls), true, `${url} 应识别我方消息：${cls}`);
  }

  const others: [string, string][] = [
    ['https://www.zhipin.com/web/geek/chat', 'item-friend'],
    ['https://www.liepin.com/im/', 'im-message-item message-other'],
    ['https://www.zhaopin.com/im/', 'message-item message-left'],
  ];
  for (const [url, cls] of others) {
    assert.equal(chatAdapter(url).hrClassRe.test(cls), true, `${url} 应识别对方消息：${cls}`);
  }
});

test('系统消息与时间戳 class 不会被当成聊天气泡', () => {
  for (const url of ['https://www.zhipin.com/web/geek/chat', 'https://www.liepin.com/im/', 'https://www.zhaopin.com/im/']) {
    const adapter = chatAdapter(url);
    assert.equal(adapter.systemClassRe.test('msg-time tip'), true, url);
    assert.equal(adapter.systemClassRe.test('message-item'), false, url);
  }
});
