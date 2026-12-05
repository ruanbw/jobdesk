import { useEffect, useState } from 'react';

import { DEFAULT_BASE_URL, api, getSettings, saveSettings } from '@/lib/api.ts';

import './style.css';

export default function App() {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getSettings().then((settings) => setBaseUrl(settings.baseUrl));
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
    <main className="options">
      <h1>boss 设置</h1>
      <p className="lead">
        扩展不把数据存在浏览器里，统一通过本机 API 写进 boss app 的 SQLite。默认端口就是 7382，一般不用改。
      </p>

      <label className="field">
        <span>接口地址</span>
        <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder={DEFAULT_BASE_URL} />
      </label>

      <div className="actions">
        <button onClick={() => void onSave()}>保存</button>
        <button className="ghost" onClick={() => void onTest()} disabled={busy}>
          测试连接
        </button>
        {status && <span className="status">{status}</span>}
      </div>
    </main>
  );
}
