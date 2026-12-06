import { api, type ChatTurn, type GreetOptions, type ReplyScenario, type Resume } from '@/lib/api.ts';
import type { JobInfo } from '@/lib/boss/messages.ts';
import { enqueue, flushAndReport, pendingCount } from '@/lib/boss/outbox.ts';
import { jobId } from '@/lib/boss/url.ts';

type Message =
  | { type: 'RECORD_JOB'; job: JobInfo; visit: boolean }
  | { type: 'SAVE_RESUME'; resume: Resume }
  | { type: 'FLUSH' }
  | { type: 'PENDING' }
  | { type: 'GENERATE_GREETING'; job: JobInfo; options?: GreetOptions }
  | { type: 'GENERATE_REPLY'; job: JobInfo; messages: ChatTurn[]; scenario: ReplyScenario; hint?: string }
  | { type: 'MODEL_STATUS' };

const HANDLED_TYPES = new Set<Message['type']>([
  'RECORD_JOB',
  'SAVE_RESUME',
  'FLUSH',
  'PENDING',
  'GENERATE_GREETING',
  'GENERATE_REPLY',
  'MODEL_STATUS',
]);

export default defineBackground(() => {
  // 点击工具栏图标 → 直接在右侧打开侧边栏
  browser.sidePanel
    ?.setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error('setPanelBehavior failed', err));

  // 唯一的写入入口：只拦截属于 background 的消息，避免抢占面板与内容脚本间的消息应答
  browser.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    const message = raw as Message | undefined;
    if (!message || !HANDLED_TYPES.has(message.type)) return false;

    void handle(message)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err instanceof Error ? err.message : String(err) }));
    return true;
  });

  // app 后起来时自动补传（没拿到 alarms 权限时跳过，不让 background 起动失败）
  if (typeof browser.alarms?.create === 'function') {
    browser.alarms.create('boss:flush', { periodInMinutes: 1 });
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === 'boss:flush') void flushAndReport();
    });
  }

  void flushAndReport();
});

async function handle(message: Message | undefined) {
  if (!message) return { ok: false };

  if (message.type === 'RECORD_JOB') {
    const { job } = message;
    const id = jobId(job.url);
    await enqueue({
      kind: 'job',
      payload: {
        id,
        title: job.title,
        salary: job.salary,
        company: job.company,
        meta: job.meta,
        tags: job.tags,
        description: job.description,
        url: job.url,
      },
    });
    if (message.visit) await enqueue({ kind: 'visit', payload: { jobId: id, visitedAt: Date.now() } });
    return flushAndReport();
  }

  if (message.type === 'SAVE_RESUME') {
    await enqueue({ kind: 'resume', payload: message.resume });
    return flushAndReport();
  }

  if (message.type === 'MODEL_STATUS') return api.providers();

  if (message.type === 'GENERATE_GREETING') {
    const { job, options } = message;
    const result = await api.generateGreeting(
      {
        id: jobId(job.url),
        title: job.title,
        salary: job.salary,
        company: job.company,
        meta: job.meta,
        tags: job.tags,
        description: job.description,
        url: job.url,
      },
      options,
    );
    return result;
  }

  if (message.type === 'GENERATE_REPLY') {
    const { job, messages, scenario, hint } = message;
    return api.generateReply({
      job: {
        id: jobId(job.url),
        title: job.title,
        salary: job.salary,
        company: job.company,
        meta: job.meta,
        tags: job.tags,
        description: job.description,
        url: job.url,
      },
      messages,
      scenario,
      hint,
    });
  }

  if (message.type === 'FLUSH') return flushAndReport();
  if (message.type === 'PENDING') return { pending: await pendingCount() };

  return { ok: false };
}
