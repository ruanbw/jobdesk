import { useState } from 'react'

import { isJobDetailUrl } from '@/lib/jobdesk/sources.ts'

import { Button, Description } from '../ui'

export function Diagnose() {
  const [output, setOutput] = useState('')
  const [busy, setBusy] = useState(false)

  const run = async () => {
    setBusy(true)
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      if (!tab?.id) {
        setOutput('没有活动标签页')
        return
      }
      if (!isJobDetailUrl(tab.url)) {
        setOutput('当前标签页不是岗位详情页：先打开任意一个岗位详情页再点「抓取诊断」。')
        return
      }
      const result = await browser.tabs.sendMessage(tab.id, { type: 'DIAGNOSE' })
      setOutput(JSON.stringify(result, null, 2).slice(0, 6000))
    } catch (err) {
      setOutput(`诊断失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button onClick={() => void run()} disabled={busy}>
        {busy ? '诊断中…' : '抓取诊断'}
      </Button>
      {output && (
        <Description muted className="mt-2 w-full">
          <pre className="max-h-80 overflow-auto font-mono text-[12px] leading-relaxed">{output}</pre>
        </Description>
      )}
    </>
  )
}
