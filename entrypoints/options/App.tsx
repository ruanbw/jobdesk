import { useEffect, useState } from 'react';

import { DEFAULT_BASE_URL, api, getSettings, saveSettings } from '@/lib/api.ts';
import { applyTheme, loadTheme, saveTheme, type Theme } from '@/lib/theme.ts';


export default function App() {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false)
  const [theme, setTheme] = useState<Theme>('auto');

  useEffect(() => {
    void getSettings().then((settings) => setBaseUrl(settings.baseUrl));
    void loadTheme().then((value) => {
      setTheme(value)
      applyTheme(value)
    });
  }, []);

  const onSave = async () => {
    await saveSettings({ baseUrl: baseUrl.trim() || DEFAULT_BASE_URL });
    setStatus('已保存');
  };

  const onTest = async () => {
    setBusy(true);
    setStatus('连接中…');
    try {
      await api.health();
      setStatus('app 在线，可以同步数据了');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setStatus(
        /Failed to fetch|NetworkError|Load failed/i.test(message)
          ? '连不上：确认 boss app 正在运行'
          : `连接失败：${message}`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex max-w-[560px] flex-col gap-4 px-6 py-10">
      <h1 className="text-xl font-semibold">boss 设置</h1>
      <p className="text-[13px] leading-relaxed text-muted">
        扩展不把数据存在浏览器里，统一通过本机 API 写进 boss app 的 SQLite。默认端口就是 7382，一般不用改。
      </p>

      <label className="flex flex-col gap-1.5">
        <span>接口地址</span>
        <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder={DEFAULT_BASE_URL} />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold text-muted">主题</span>
        <select
          value={theme}
          onChange={(event) => {
            const next = event.target.value as Theme;
            setTheme(next);
            void saveTheme(next);
          }}
        >
          <option value="auto">跟随系统</option>
          <option value="light">浅色</option>
          <option value="dark">深色</option>
        </select>
      </label>

      <div className="flex items-center gap-2.5">
        <button className="rounded-md bg-accent px-3.5 py-1.5 text-[13px] text-white hover:brightness-105" onClick={() => void onSave()}>保存</button>
        <button className="rounded-md border border-line px-3.5 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => void onTest()} disabled={busy}>
          测试连接
        </button>
        {status && <span className="text-[12.5px] text-muted">{status}</span>}
      </div>
    </main>
  );
}
