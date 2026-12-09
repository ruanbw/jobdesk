import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api.ts';

export function useModelStatus() {
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [names, setNames] = useState<string[]>([]);
  const seqRef = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const result = await api.providers();
      if (seq !== seqRef.current) return;
      setReady(Boolean(result.ready));
      setNames(result.providers.filter((provider) => provider.defaultModel).map((provider) => provider.name));
      setOffline(false);
    } catch {
      if (seq !== seqRef.current) return;
      setReady(false);
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30_000);
    const onFocus = () => void refresh();
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  return { ready, offline, names, refresh };
}
