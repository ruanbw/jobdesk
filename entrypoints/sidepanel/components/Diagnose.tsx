import { useState } from 'react';

/** 抓不到数据时用：把各选择器的命中数、页面主要 class 打出来，方便按真实 DOM 调 */
export function Diagnose() {
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        setOutput('没有活动标签页');
        return;
      }
      const result = await browser.tabs.sendMessage(tab.id, { type: 'DIAGNOSE' });
      setOutput(JSON.stringify(result, null, 2).slice(0, 6000));
    } catch (err) {
      setOutput(`诊断失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className="rounded-md border border-line px-3 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => void run()} disabled={busy}>
        {busy ? '诊断中…' : '抓取诊断'}
      </button>
      {output && <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3 font-mono text-[11.5px] leading-normal">{output}</pre>}
    </>
  );
}
