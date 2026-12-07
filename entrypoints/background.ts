import {
  api,
  hasPendingFilterRules,
  loadCachedFilterRules,
  pushPendingFilterRules,
  saveCachedFilterRules,
  type ChatTurn,
  type FilterRules,
  type GreetOptions,
  type JobStage,
  type ListContext,
  type ReplyScenario,
  type Resume,
  type ViewedJobSummary,
} from '@/lib/api.ts';
import type { JobInfo } from '@/lib/jobdesk/messages.ts';
import { enqueue, flushAndReport, pendingCount } from '@/lib/jobdesk/outbox.ts';
import { jobId } from '@/lib/jobdesk/url.ts';
import { pushPendingTheme } from '@/lib/theme.ts';

type Message =
  | { type: 'RECORD_JOB'; job: JobInfo; visit: boolean }
  | { type: 'SAVE_RESUME'; resume: Resume }
  | { type: 'FLUSH' }
  | { type: 'PENDING' }
  | { type: 'GENERATE_GREETING'; job: JobInfo; options?: GreetOptions }
  | { type: 'GENERATE_REPLY'; job: JobInfo; messages: ChatTurn[]; scenario: ReplyScenario; hint?: string }
  | { type: 'MODEL_STATUS' }
  | { type: 'GET_LIST_CONTEXT' }
  | { type: 'UPDATE_JOB_STAGE'; jobId: string; stage: JobStage }
  | { type: 'UPDATE_JOB_NOTE'; jobId: string; note: string }
  | { type: 'OPEN_OPTIONS' };

const HANDLED_TYPES = new Set<Message['type']>([
  'RECORD_JOB',
  'SAVE_RESUME',
  'FLUSH',
  'PENDING',
  'GENERATE_GREETING',
  'GENERATE_REPLY',
  'MODEL_STATUS',
  'GET_LIST_CONTEXT',
  'UPDATE_JOB_STAGE',
  'UPDATE_JOB_NOTE',
  'OPEN_OPTIONS',
]);

export default defineBackground(() => {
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
    browser.alarms.create('jobdesk:flush', { periodInMinutes: 1 });
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === 'jobdesk:flush') {
        void pushPendingTheme();
        void pushPendingFilterRules();
        void flushAndReport();
      }
    });
  }

  // 桌面端上次没起来时改的主题与排雷规则，现在补推
  void pushPendingTheme();
  void pushPendingFilterRules();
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
        source: job.source,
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
        source: job.source,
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
        source: job.source,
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

  if (message.type === 'GET_LIST_CONTEXT') {
    const [jobsResult, settingsResult] = await Promise.allSettled([api.listJobs(200), api.getSettings()]);

    const viewedJobs: Record<string, ViewedJobSummary> = {};
    // 只有拿到岗位列表才算「已看」数据完整。否则列表页会拿空表覆盖本地已看记录，
    // 所有「已看 N 次」徐标与「隐藏已看」会在一次超时后静默失效。
    const viewedLoaded = jobsResult.status === 'fulfilled';

    if (jobsResult.status === 'fulfilled') {
      for (const job of jobsResult.value) {
        if (!job.id) continue;
        viewedJobs[job.id] = {
          id: job.id,
          visits: Math.max(1, job.visits || 1),
          title: job.title || '',
        };
      }
    }

    let filterRules: FilterRules;
    if (await hasPendingFilterRules()) {
      // 本地有还没推上去的修改：别用远端旧值覆盖，等 alarm 补推成功再说
      filterRules = await loadCachedFilterRules();
    } else if (settingsResult.status === 'fulfilled' && settingsResult.value.filterRules) {
      filterRules = await saveCachedFilterRules(settingsResult.value.filterRules);
    } else {
      filterRules = await loadCachedFilterRules();
    }

    const result: ListContext = { online: viewedLoaded, viewedJobs, filterRules };
    return result;
  }

  if (message.type === 'UPDATE_JOB_STAGE') {
    return api.updateJobStage(message.jobId, message.stage);
  }

  if (message.type === 'UPDATE_JOB_NOTE') {
    return api.updateJobNote(message.jobId, message.note);
  }

  if (message.type === 'OPEN_OPTIONS') {
    await browser.runtime.openOptionsPage();
    return { ok: true };
  }

  if (message.type === 'FLUSH') return flushAndReport();
  if (message.type === 'PENDING') return { pending: await pendingCount() };

  return { ok: false };
}
