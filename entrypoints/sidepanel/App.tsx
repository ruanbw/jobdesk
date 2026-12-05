import { useCallback, useEffect, useState } from 'react';

import { HISTORY_KEY, clearHistory, getHistory, removeEntry, type HistoryEntry } from '@/lib/boss/history.ts';

import { HistoryView } from './components/HistoryView.tsx';
import { JobView } from './components/JobView.tsx';
import { ResumeView } from './components/ResumeView.tsx';
import { useActiveJob } from './hooks/useActiveJob.ts';
import { useResume } from './hooks/useResume.ts';

import './App.css';

type View = 'current' | 'history' | 'mine';

export default function App() {
  const { job, status, refresh } = useActiveJob();
  const { resume, notice, syncing, sync, clear } = useResume();
  const [view, setView] = useState<View>('current');
  const [entries, setEntries] = useState<HistoryEntry[]>([]);

  const loadHistory = useCallback(async () => {
    setEntries(await getHistory());
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  // 内容脚本写入新记录时，历史列表实时跟着刷新
  useEffect(() => {
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && HISTORY_KEY in changes) void loadHistory();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [loadHistory]);

  const currentView =
    status === 'ready' && job ? (
      <JobView job={job} onRefresh={() => void refresh()} />
    ) : (
      <div className="placeholder">
        {status === 'loading' && <p>正在读取岗位信息…</p>}
        {status === 'not-job-page' && <p>当前标签页不是 BOSS 直聘岗位详情页。打开一个岗位页后，这里会自动显示岗位需求。</p>}
        {status === 'no-data' && <p>已在岗位页，但没抓到职位描述。页面可能还没加载完，点下面的按钮重试。</p>}
        <button className="button" onClick={() => void refresh()}>
          重新读取
        </button>
      </div>
    );

  return (
    <main className="panel">
      <nav className="tabs">
        <button className={`tab ${view === 'current' ? 'tab--active' : ''}`} onClick={() => setView('current')}>
          当前岗位
        </button>
        <button
          className={`tab ${view === 'history' ? 'tab--active' : ''}`}
          onClick={() => {
            setView('history');
            void loadHistory();
          }}
        >
          历史
          {entries.length > 0 && <span className="tab__badge">{entries.length}</span>}
        </button>
        <button className={`tab ${view === 'mine' ? 'tab--active' : ''}`} onClick={() => setView('mine')}>
          我的
        </button>
      </nav>

      {view === 'current' && currentView}
      {view === 'history' && (
        <HistoryView
          entries={entries}
          onOpen={(url) => void browser.tabs.create({ url })}
          onDelete={(id) => void removeEntry(id)}
          onClear={() => void clearHistory()}
        />
      )}
      {view === 'mine' && (
        <ResumeView resume={resume} notice={notice} syncing={syncing} onSync={() => void sync()} onClear={() => void clear()} />
      )}
    </main>
  );
}
