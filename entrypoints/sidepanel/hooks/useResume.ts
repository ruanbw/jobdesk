import { useCallback, useEffect, useState } from 'react';

import { api, type Resume } from '@/lib/api.ts';
import { isResumeUrl } from '@/lib/jobdesk/resume.ts';

export function useResume() {
  const [resume, setResume] = useState<Resume | null>(null);
  const [notice, setNotice] = useState('');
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
  }, [reload]);

  const sync = useCallback(async () => {
    setSyncing(true);
    setNotice('');
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !isResumeUrl(tab.url)) {
        setNotice('当前标签页不是 BOSS 在线简历页，先在那边打开简历再同步。');
        return;
      }

      const data = (await browser.tabs.sendMessage(tab.id, { type: 'GET_RESUME' })) as Resume | undefined;
      if (!data || (!data.sections.length && !data.text)) {
        setNotice('页面里没解析到简历内容，确认简历已加载完再点一次。');
        return;
      }

      const result = (await browser.runtime.sendMessage({
        type: 'SAVE_RESUME',
        resume: { ...data, syncedAt: Date.now() },
      })) as { sent?: number; pending?: number; error?: string } | undefined;

      // 还有 pending 说明简历可能还躺在离线队列里（flush 复用的结果可能不含本条），不能误报已同步
      if (result?.error || (result?.pending ?? 0) > 0) {
        setNotice(`已存入待同步队列（${result?.pending ?? 0} 条），app 启动后会自动补传。`);
        setOffline(true);
        return;
      }

      setNotice(`已同步 ${data.sections.length} 个分区到 app。`);
      await reload();
    } catch {
      setNotice('内容脚本还没就绪，刷新简历页后再点同步。');
    } finally {
      setSyncing(false);
    }
  }, [reload]);

  return { resume, notice, syncing, offline, sync };
}
