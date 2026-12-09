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

const LAST_PUSH_KEY = 'jobdesk:lastPendingPushAt';

export default defineBackground(() => {
  // sidePanel 存在但 setPanelBehavior 缺失（旧浏览器）时不能同步抛错，否则后面的 onMessage 注册不到
  try {
    const result = browser.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true });
    result?.catch((err) => console.error('setPanelBehavior failed', err));
    if (!result && browser.action?.onClicked) {
      // 没有 sidePanel 时回退到选项页，至少扩展还能用（仅登记一次，SW 重启重复登记由浏览器按脚本去重）
      browser.action.onClicked.addListener(() => {
        browser.runtime.openOptionsPage().catch(() => {});
      });
    }
  } catch (err) {
    console.error('setPanelBehavior failed', err);
  }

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
  // defineBackground 回调在每次 SW 唤醒都会跑：无条件 create alarm 会重置周期，
  // 无节流地补推会让每次消息唤醒都打注定失败的请求。alarm 已存在就不重设；
  // 启动补推走 60 秒节流（时间戳落 storage，跨 SW 实例有效），alarm 触发时强制补推。
  if (typeof browser.alarms?.create === 'function') {
    void browser.alarms
      .get('jobdesk:flush')
      .then((existing) => {
        if (!existing) browser.alarms.create('jobdesk:flush', { periodInMinutes: 1 });
      })
      .catch(() => {
        browser.alarms.create('jobdesk:flush', { periodInMinutes: 1 });
      });
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === 'jobdesk:flush') {
        void pushPendingThrottled(true);
      }
    });
  }

  // 桌面端上次没起来时改的主题与排雷规则，现在补推（节流后）
  void pushPendingThrottled(false);
});

async function pushPendingThrottled(force: boolean): Promise<void> {
  if (!force) {
    try {
      const stored = await browser.storage.local.get(LAST_PUSH_KEY);
      const last = Number(stored[LAST_PUSH_KEY] ?? 0);
      if (last && Date.now() - last < 60_000) return;
    } catch {
      // 读不到时间戳就照常推一轮
    }
  }
  try {
    await browser.storage.local.set({ [LAST_PUSH_KEY]: Date.now() });
  } catch {
    // 时间戳写失败不影响本轮补推
  }
  void pushPendingTheme();
  void pushPendingFilterRules();
  void flushAndReport();
}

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
    // queued=true 是给内容脚本的入队确认：先确认已落袋，再单独报告 flush 结果
    //（桌面端离线时 flush 报错只代表没送达、数据已在队列里，内容脚本不应因此重发）
    return { queued: true, ...(await flushAndReport()) };
  }

  if (message.type === 'SAVE_RESUME') {
    await enqueue({ kind: 'resume', payload: message.resume });
    return { queued: true, ...(await flushAndReport()) };
  }

  if (message.type === 'MODEL_STATUS') {
    try {
      return await api.providers();
    } catch {
      // 桌面端没启动 ≠ 没配模型：带 offline 标记让聊天脚本显示正确文案
      return { ready: false, offline: true, providers: [] };
    }
  }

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
    // 拉取开始时的本地规则快照：岗位列表请求可能拖很久，期间另一上下文存了新规则，
    // 不能让随后才应用的旧远端设置快照把新规则冲掉（应用前比对快照未变才写）
    const localRulesAtStart = JSON.stringify(await loadCachedFilterRules());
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
    } else if (
      settingsResult.status === 'fulfilled' &&
      settingsResult.value.filterRules &&
      JSON.stringify(await loadCachedFilterRules()) === localRulesAtStart
    ) {
      filterRules = await saveCachedFilterRules(settingsResult.value.filterRules);
    } else {
      filterRules = await loadCachedFilterRules();
    }

    const result: ListContext = { online: viewedLoaded, viewedJobs, filterRules };
    return result;
  }

  // 阶段/备注走离线队列：桌面端离线时先落袋（queued），恢复后自动补传，不再直连失败即丢
  if (message.type === 'UPDATE_JOB_STAGE') {
    if (!message.jobId) return { queued: false, error: '缺少岗位 ID' };
    await enqueue({ kind: 'stage', payload: { jobId: message.jobId, stage: message.stage } });
    return { queued: true, ...(await flushAndReport()) };
  }

  if (message.type === 'UPDATE_JOB_NOTE') {
    if (!message.jobId) return { queued: false, error: '缺少岗位 ID' };
    await enqueue({ kind: 'note', payload: { jobId: message.jobId, note: message.note } });
    return { queued: true, ...(await flushAndReport()) };
  }

  if (message.type === 'OPEN_OPTIONS') {
    await browser.runtime.openOptionsPage();
    return { ok: true };
  }

  if (message.type === 'FLUSH') return flushAndReport();
  if (message.type === 'PENDING') return { pending: await pendingCount() };

  return { ok: false };
}
