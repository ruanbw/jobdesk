import { useCallback, useEffect, useState } from 'react';

import { clearResume, isResumeUrl, loadResume, saveResume, type Resume } from '@/lib/boss/resume.ts';

export function useResume() {
  const [resume, setResume] = useState<Resume | null>(null);
  const [notice, setNotice] = useState('');
  const [syncing, setSyncing] = useState(false);

  const reload = useCallback(async () => {
    setResume(await loadResume());
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** 从当前标签页的在线简历页抓一次并保存 */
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

      await saveResume({ ...data, syncedAt: Date.now() });
      await reload();
      setNotice(`已同步 ${data.sections.length} 个分区。`);
    } catch {
      setNotice('内容脚本还没就绪，刷新简历页后再点同步。');
    } finally {
      setSyncing(false);
    }
  }, [reload]);

  const clear = useCallback(async () => {
    await clearResume();
    await reload();
    setNotice('已删除本机保存的简历快照。');
  }, [reload]);

  return { resume, notice, syncing, sync, clear };
}
