import { useCallback, useEffect, useState } from 'react';

import { api, type Job } from '@/lib/api.ts';
import { pendingCount } from '@/lib/boss/outbox.ts';

export function useJobs() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setJobs(await api.listJobs());
      setOffline(false);
    } catch {
      setOffline(true);
    }
    setPending(await pendingCount().catch(() => 0));
  }, []);

  useEffect(() => {
    void refresh();
    // app 在更新数据时面板不会收到推送，靠轮询跟上
    const timer = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(timer);
  }, [refresh]);

  return { jobs, offline, pending, refresh };
}
