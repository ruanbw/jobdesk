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
      <div className="flex flex-col items-start gap-3 text-[13.5px] text-muted">
        {status === 'loading' && <p>正在读取岗位信息…</p>}
        {status === 'not-job-page' && <p>当前标签页不是 BOSS 直聘岗位详情页。打开一个岗位页后，这里会自动显示岗位需求。</p>}
        {status === 'no-data' && <p>已在岗位页，但没抓到职位描述。页面可能还没加载完，点下面的按钮重试。</p>}
        <button className="rounded-md bg-accent px-3 py-1.5 text-[13px] text-white hover:brightness-105" onClick={() => void refresh()}>
          重新读取
        </button>
        {status !== 'loading' && <Diagnose />}
      </div>
    );

  return (
    <main className="flex min-h-full flex-col gap-4 px-4 pb-4 pt-3">
      <nav className="sticky top-0 z-10 flex gap-1 rounded-lg border border-line bg-surface p-0.5">
        <button className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[13px] transition-colors ${view === 'current' ? 'bg-canvas text-body shadow-sm' : 'text-muted hover:text-body'}`} onClick={() => setView('current')}>
          当前岗位
        </button>
        <button
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[13px] transition-colors ${view === 'history' ? 'bg-canvas text-body shadow-sm' : 'text-muted hover:text-body'}`}
          onClick={() => {
            setView('history');
            void refreshJobs();
          }}
        >
          历史
          {jobs.length > 0 && <span className="min-w-[18px] rounded-full bg-accent-soft px-1.5 text-center text-[11px] leading-[18px] text-accent">{jobs.length}</span>}
        </button>
        <button className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[13px] transition-colors ${view === 'mine' ? 'bg-canvas text-body shadow-sm' : 'text-muted hover:text-body'}`} onClick={() => setView('mine')}>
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
