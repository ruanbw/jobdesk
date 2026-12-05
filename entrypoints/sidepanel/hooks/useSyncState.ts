import { useCallback, useEffect, useState } from 'react';

import { SYNC_KEY, type SyncState } from '@/lib/boss/outbox.ts';

/** 最近一次同步结果：让"为什么没同步上"在面板里可见 */
export function useSyncState() {
  const [state, setState] = useState<SyncState | null>(null);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    const stored = await browser.storage.local.get(SYNC_KEY);
    setState((stored[SYNC_KEY] as SyncState | undefined) ?? null);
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
    try {
      await browser.runtime.sendMessage({ type: 'FLUSH' });
      await load();
    } finally {
      setRetrying(false);
    }
  }, [load]);

  return { state, retrying, retry };
}
