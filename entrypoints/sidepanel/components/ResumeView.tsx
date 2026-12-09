import { useEffect, useRef, useState } from 'react'

import type { Resume } from '@/lib/api.ts'
import type { ResumeNotice } from '../hooks/useResume'
import { Button, Description, Hint, Notice, cn } from '../ui'
import { IconCheck, IconChevronDown, IconCopy, IconRefresh } from '../ui/icons.tsx'

interface Props {
  resume: Resume | null
  notice: ResumeNotice | null
  syncing: boolean
  offline: boolean
  onSync: () => void
}

export function ResumeView({ resume, notice, syncing, offline, onSync }: Props) {
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => clearTimeout(copyTimerRef.current)
  }, [])

  const copyAll = async () => {
    if (!resume) return
    const text = [
      resume.name,
      resume.phone,
      resume.email,
      '',
      ...resume.sections.map((section) => `## ${section.label}\n${section.text}`),
    ]
      .filter(Boolean)
      .join('\n')
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      setCopyFailed(true)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopyFailed(false), 2500)
      return
    }
    setCopyFailed(false)
    setCopied(true)
    clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
  }

  return (
    <>
      {offline && <Notice kind="muted">桌面端未运行，启动 JobDesk 桌面端后可同步并查看本地简历。</Notice>}

      {resume ? (
        <>
          <header className="flex flex-col gap-1 border-b border-line pb-3.5">
            <h1 className="text-[17px] font-semibold leading-snug text-body">{resume.name || '我的简历'}</h1>
            {(resume.phone || resume.email) && (
              <p className="text-[14px] text-body2">{[resume.phone, resume.email].filter(Boolean).join(' · ')}</p>
            )}
            <Hint className="text-[12px] tabular-nums">
              同步于 {new Date(resume.syncedAt).toLocaleString()} · {resume.sections.length} 个分区
            </Hint>
          </header>

          {resume.sections.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {resume.sections.map((section) => {
                const open = expanded === section.key
                return (
                  <li key={section.key} className="overflow-hidden rounded-xl border border-line bg-surface">
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-[14px] font-medium text-body transition-colors hover:bg-surface2/60"
                      onClick={() => setExpanded(open ? null : section.key)}
                      aria-expanded={open}
                    >
                      <span>{section.label}</span>
                      <IconChevronDown
                        size={15}
                        className={cn('shrink-0 text-muted transition-transform duration-150', open && 'rotate-180')}
                      />
                    </button>
                    {open && (
                      <div className="whitespace-pre-wrap break-words border-t border-line bg-canvas px-3.5 py-3 text-[14px] leading-[1.68] text-body">
                        {section.text}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            <Description>{resume.text.slice(0, 4000)}</Description>
          )}
        </>
      ) : (
        <div className="flex flex-col items-start gap-2 rounded-xl border border-line bg-surface p-4 text-[14px] text-muted">
          <p className="font-medium text-body">桌面端还没有简历快照</p>
          <p className="text-[13px] leading-relaxed">
            在 BOSS 直聘里打开「在线简历」页面，回到这里点击「同步简历」，即可存入本机数据库用于匹配岗位。
          </p>
        </div>
      )}

      {notice && <Notice kind={notice.kind}>{notice.text}</Notice>}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Button variant="primary" size="sm" onClick={onSync} disabled={syncing}>
          <IconRefresh size={13} className={syncing ? 'animate-spin' : ''} />
          {syncing ? '同步中…' : resume ? '重新同步' : '同步简历'}
        </Button>
        {resume && (
          <Button size="sm" onClick={() => void copyAll()}>
            {copied ? <IconCheck size={13} className="text-success" /> : <IconCopy size={13} />}
            {copied ? '已复制' : copyFailed ? '复制失败，请重试' : '复制全文'}
          </Button>
        )}
      </div>
    </>
  )
}
