import { useCallback, useEffect, useState } from 'react';

import { SYNC_KEY, type SyncState } from '@/lib/jobdesk/outbox.ts';

export function useSyncState() {
  const [state, setState] = useState<SyncState | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');

  const load = useCallback(async () => {
    try {
      const stored = await browser.storage.local.get(SYNC_KEY);
      setState((stored[SYNC_KEY] as SyncState | undefined) ?? null);
    } catch {
      // 存储读不到时横幅保持现状，不让未处理拒绝吞掉重试反馈
    }
  }, []);

  useEffect(() => {
    void load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && SYNC_KEY in changes) void load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [load]);

  const retry = useCallback(async () => {
    setRetrying(true);
    setRetryError('');
    try {
      await browser.runtime.sendMessage({ type: 'FLUSH' });
      await load();
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : String(err));
    } finally {
      setRetrying(false);
    }
  }, [load]);

  return { state, retrying, retry, retryError };
}
