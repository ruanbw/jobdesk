import { useState } from 'react';

import { Diagnose } from './components/Diagnose.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { JobView } from './components/JobView.tsx';
import { ResumeView } from './components/ResumeView.tsx';
import { SyncBanner } from './components/SyncBanner.tsx';
import { useActiveJob } from './hooks/useActiveJob.ts';
import { useJobs } from './hooks/useJobs.ts';
import { useModelStatus } from './hooks/useModelStatus.ts';
import { useResume } from './hooks/useResume.ts';
import { useSyncState } from './hooks/useSyncState.ts';

import './App.css';

type View = 'current' | 'history' | 'mine';

export default function App() {
  const { job, status, refresh } = useActiveJob();
  const { jobs, offline: jobsOffline, pending, refresh: refreshJobs } = useJobs();
  const { resume, notice, syncing, offline: resumeOffline, sync } = useResume();
  const { ready: modelReady } = useModelStatus();
  const { state: syncState, retrying, retry } = useSyncState();
  const [view, setView] = useState<View>('current');

  const currentView =
    status === 'ready' && job ? (
      <JobView job={job} onRefresh={() => void refresh()} modelReady={modelReady} />
    ) : (
      <div className="placeholder">
        {status === 'loading' && <p>正在读取岗位信息…</p>}
        {status === 'not-job-page' && <p>当前标签页不是 BOSS 直聘岗位详情页。打开一个岗位页后，这里会自动显示岗位需求。</p>}
        {status === 'no-data' && <p>已在岗位页，但没抓到职位描述。页面可能还没加载完，点下面的按钮重试。</p>}
        <button className="button" onClick={() => void refresh()}>
          重新读取
        </button>
        {status !== 'loading' && <Diagnose />}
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
            void refreshJobs();
          }}
        >
          历史
          {jobs.length > 0 && <span className="tab__badge">{jobs.length}</span>}
        </button>
        <button className={`tab ${view === 'mine' ? 'tab--active' : ''}`} onClick={() => setView('mine')}>
          我的
        </button>
      </nav>

      <SyncBanner
        state={syncState}
        retrying={retrying}
        onRetry={() => {
          void retry().then(() => void refreshJobs());
        }}
      />

      {view === 'current' && currentView}
      {view === 'history' && (
        <HistoryView jobs={jobs} offline={jobsOffline} pending={pending} onOpen={(url) => void browser.tabs.create({ url })} />
      )}
      {view === 'mine' && (
        <ResumeView resume={resume} notice={notice} syncing={syncing} offline={resumeOffline} onSync={() => void sync()} />
      )}
    </main>
  );
}
