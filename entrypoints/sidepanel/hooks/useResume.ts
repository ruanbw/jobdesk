import { useCallback, useEffect, useState } from 'react';

import { api, type Resume } from '@/lib/api.ts';
import { isResumeUrl } from '@/lib/jobdesk/resume.ts';
import { SYNC_KEY } from '@/lib/jobdesk/outbox.ts';

export interface ResumeNotice {
  text: string;
  kind: 'ok' | 'error' | 'muted';
}

export function useResume() {
  const [resume, setResume] = useState<Resume | null>(null);
  const [notice, setNotice] = useState<ResumeNotice | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [offline, setOffline] = useState(false);

  const reload = useCallback(async () => {
    try {
      setResume(await api.getResume());
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    void reload();
    // 桌面端后来启动、或离线队列被 alarm 补传成功时不重开侧边栏也要恢复：
    // 窗口聚焦/可见时重拉，SYNC_KEY 变化（队列状态更新）时也重拉
    const onFocus = () => void reload();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && SYNC_KEY in changes) void reload();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, [reload]);

  const sync = useCallback(async () => {
    setSyncing(true);
    setNotice(null);
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !isResumeUrl(tab.url)) {
        setNotice({ text: '当前标签页不是 BOSS 在线简历页，先在那边打开简历再同步。', kind: 'error' });
        return;
      }

      const data = (await browser.tabs.sendMessage(tab.id, { type: 'GET_RESUME' })) as Resume | undefined;
      if (!data || (!data.sections.length && !data.text)) {
        setNotice({ text: '页面里没解析到简历内容，确认简历已加载完再点一次。', kind: 'error' });
        return;
      }

      const result = (await browser.runtime.sendMessage({
        type: 'SAVE_RESUME',
        resume: { ...data, syncedAt: Date.now() },
      })) as { sent?: number; pending?: number; error?: string } | undefined;

      // 还有 pending 说明简历可能还躺在离线队列里（flush 复用的结果可能不含本条），不能误报已同步
      if (result?.error || (result?.pending ?? 0) > 0) {
        setNotice({ text: `已存入待同步队列（${result?.pending ?? 0} 条），app 启动后会自动补传。`, kind: 'muted' });
        setOffline(true);
        return;
      }

      setNotice({ text: `已同步 ${data.sections.length} 个分区到 app。`, kind: 'ok' });
      await reload();
    } catch {
      setNotice({ text: '内容脚本还没就绪，刷新简历页后再点同步。', kind: 'error' });
    } finally {
      setSyncing(false);
    }
  }, [reload]);

  return { resume, notice, syncing, offline, sync };
}
