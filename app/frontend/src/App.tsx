import { useEffect, useMemo, useState } from 'react'

import { Connection, Jobs, Resume } from '../bindings/bossapp/dataservice'
import Agent from './Agent'
import Chat from './Chat'
import Models from './Models'
import UpdateCard from './UpdateCard'
import type { Job } from '../bindings/bossapp/internal/store/models'
import type { Resume as ResumeModel } from '../bindings/bossapp/internal/store/models'

type Tab = 'jobs' | 'resume' | 'chat' | 'models' | 'agent' | 'connect'

const TABS: { key: Tab; label: string }[] = [
  { key: 'jobs', label: '岗位' },
  { key: 'resume', label: '简历' },
  { key: 'chat', label: '聊天' },
  { key: 'models', label: '模型' },
  { key: 'agent', label: 'Agent' },
  { key: 'connect', label: '接入' },
]

function formatTime(ts: number) {
  if (!ts) return '—'
  return new Date(ts).toLocaleString()
}

export default function App() {
  const [tab, setTab] = useState<Tab>('jobs')
  const [jobs, setJobs] = useState<Job[]>([])
  const [resume, setResume] = useState<ResumeModel | null>(null)
  const [connection, setConnection] = useState<Record<string, string | undefined>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const load = async () => {
      try {
        const [list, latest, info] = await Promise.all([Jobs(200), Resume(), Connection()])
        setJobs(list ?? [])
        setResume(latest ?? null)
        setConnection(info ?? {})
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }
    void load()
    const timer = setInterval(() => void load(), 10_000)
    return () => clearInterval(timer)
  }, [])

  const current = useMemo(() => jobs.find((job) => job.id === selected) ?? jobs[0] ?? null, [jobs, selected])

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-6 border-b border-line px-4 pb-2 pt-6 [-webkit-app-region:drag]">
        <h1 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-accent">boss</h1>
        <nav className="flex gap-1 [-webkit-app-region:no-drag]">
          {TABS.map((item) => (
            <button
              key={item.key}
              onClick={() => setTab(item.key)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-[13px] transition-colors ${
                tab === item.key
                  ? 'border-line bg-surface2 text-body'
                  : 'border-transparent text-muted hover:text-body'
              }`}
            >
              {item.label}
              {item.key === 'jobs' && jobs.length > 0 && (
                <span className="min-w-[18px] rounded-full bg-accent-soft px-1.5 text-center text-[11px] leading-[17px] text-accent">
                  {jobs.length}
                </span>
              )}
            </button>
          ))}
        </nav>
      </header>

      {error && <p className="mx-6 mt-3 text-[12.5px] text-danger">读取失败：{error}</p>}

      {tab === 'jobs' && (
        <div className="grid min-h-0 flex-1 grid-cols-[320px_1fr]">
          <ul className="overflow-y-auto border-r border-line p-2.5">
            {jobs.length === 0 && <li className="text-[13px] text-muted">还没有记录，去浏览器里逛几个岗位页。</li>}
            {jobs.map((job) => (
              <li key={job.id}>
                <button
                  onClick={() => setSelected(job.id)}
                  className={`flex w-full flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                    current?.id === job.id ? 'border-line bg-surface2' : 'border-transparent hover:bg-surface'
                  }`}
                >
                  <span className="truncate text-[13.5px] font-semibold text-body">{job.title || job.url}</span>
                  <span className="truncate text-xs text-muted">
                    {[job.salary, job.company].filter(Boolean).join(' · ') || '—'}
                  </span>
                  <span className="truncate text-xs text-muted/75">
                    {formatTime(job.lastSeen)}
                    {job.visits > 1 && ` · ${job.visits} 次`}
                  </span>
                </button>
              </li>
            ))}
          </ul>

          <article className="flex flex-col gap-2.5 overflow-y-auto px-6 pb-8 pt-5">
            {current ? (
              <>
                <h2 className="text-xl font-semibold leading-snug">{current.title || '未命名岗位'}</h2>
                {current.salary && <p className="text-[15px] font-semibold text-accent">{current.salary}</p>}
                {current.company && <p className="text-[13px] text-muted">{current.company}</p>}
                {current.meta?.length > 0 && (
                  <ul className="flex flex-wrap gap-1.5">
                    {current.meta.map((item) => (
                      <li key={item} className="rounded bg-surface px-2 py-0.5 text-xs text-muted">
                        {item}
                      </li>
                    ))}
                  </ul>
                )}
                <pre className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3.5 font-sans text-[13.5px] leading-relaxed">
                  {current.description || '没有存到职位描述。'}
                </pre>
                <a className="self-start text-[13px] text-accent" href={current.url} target="_blank" rel="noreferrer">
                  打开原页面
                </a>
              </>
            ) : (
              <p className="text-[13px] text-muted">选左边一条岗位看看。</p>
            )}
          </article>
        </div>
      )}

      {tab === 'resume' && (
        <div className="flex flex-col gap-3.5 overflow-y-auto px-6 pb-8 pt-5">
          {resume ? (
            <>
              <h2 className="text-xl font-semibold leading-snug">{resume.name || '我的简历'}</h2>
              <p className="text-[13px] text-muted">
                {[resume.phone, resume.email].filter(Boolean).join(' · ')} · 同步于 {formatTime(resume.syncedAt)}
              </p>
              {resume.sections?.length > 0 ? (
                resume.sections.map((section) => (
                  <section key={section.key}>
                    <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">{section.label}</h3>
                    <pre className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3.5 font-sans text-[13.5px] leading-relaxed">
                      {section.text}
                    </pre>
                  </section>
                ))
              ) : (
                <pre className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3.5 font-sans text-[13.5px] leading-relaxed">
                  {resume.text}
                </pre>
              )}
            </>
          ) : (
            <p className="text-[13px] text-muted">还没有简历快照，去浏览器里同步一次。</p>
          )}
        </div>
      )}

      {tab === 'chat' && <Chat />}
      {tab === 'models' && <Models />}
      {tab === 'agent' && <Agent />}

      {tab === 'connect' && (
        <div className="flex flex-col gap-3.5 overflow-y-auto px-6 pb-8 pt-5">
          <h2 className="text-xl font-semibold leading-snug">扩展接入信息</h2>
          <p className="text-[13px] text-muted">
            扩展默认连 http://127.0.0.1:7382，不需要 token；对不上时改扩展选项里的地址。
          </p>
          <UpdateCard />

          <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-2 text-[13px]">
            <dt className="text-muted">接口地址</dt>
            <dd>{connection.baseUrl}</dd>
            <dt className="text-muted">数据库</dt>
            <dd className="break-all font-mono text-[12.5px]">{connection.dbPath}</dd>
          </dl>
        </div>
      )}
    </div>
  )
}
