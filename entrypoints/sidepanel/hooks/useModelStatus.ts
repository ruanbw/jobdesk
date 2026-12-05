import { useCallback, useEffect, useState } from 'react';

import { api } from '@/lib/api.ts';

/** 面板判断「能不能生成打招呼语」：app 里至少有一个平台选了默认模型 */
export function useModelStatus() {
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [names, setNames] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    try {
      const result = await api.providers();
      setReady(Boolean(result.ready));
      setNames(result.providers.filter((provider) => provider.defaultModel).map((provider) => provider.name));
      setOffline(false);
    } catch {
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
