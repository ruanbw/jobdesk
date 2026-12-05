import { useEffect, useMemo, useState } from 'react'

import { Connection, Jobs, Resume } from '../bindings/bossapp/dataservice'
import Agent from './Agent'
import Chat from './Chat'
import Models from './Models'
import UpdateCard from './UpdateCard'
import type { Job } from '../bindings/bossapp/internal/store/models'
import type { Resume as ResumeModel } from '../bindings/bossapp/internal/store/models'

type Tab = 'jobs' | 'resume' | 'chat' | 'models' | 'agent' | 'connect'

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
    <div className="app">
      <header className="topbar">
        <h1>boss</h1>
        <nav>
          <button className={tab === 'jobs' ? 'active' : ''} onClick={() => setTab('jobs')}>
            岗位 {jobs.length > 0 && <span className="badge">{jobs.length}</span>}
          </button>
          <button className={tab === 'resume' ? 'active' : ''} onClick={() => setTab('resume')}>
            简历
          </button>
          <button className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}>
            聊天
          </button>
          <button className={tab === 'models' ? 'active' : ''} onClick={() => setTab('models')}>
            模型
          </button>
          <button className={tab === 'agent' ? 'active' : ''} onClick={() => setTab('agent')}>
            Agent
          </button>
          <button className={tab === 'connect' ? 'active' : ''} onClick={() => setTab('connect')}>
            接入
          </button>
        </nav>
      </header>

      {error && <p className="notice">读取失败：{error}</p>}

      {tab === 'jobs' && (
        <div className="split">
          <ul className="list">
            {jobs.length === 0 && <li className="empty">还没有记录，去浏览器里逛几个岗位页。</li>}
            {jobs.map((job) => (
              <li key={job.id}>
                <button className={current?.id === job.id ? 'row active' : 'row'} onClick={() => setSelected(job.id)}>
                  <span className="row__title">{job.title || job.url}</span>
                  <span className="row__sub">{[job.salary, job.company].filter(Boolean).join(' · ') || '—'}</span>
                  <span className="row__meta">
                    {formatTime(job.lastSeen)}
                    {job.visits > 1 && ` · ${job.visits} 次`}
                  </span>
                </button>
              </li>
            ))}
          </ul>

          <article className="detail">
            {current ? (
              <>
                <h2>{current.title || '未命名岗位'}</h2>
                {current.salary && <p className="salary">{current.salary}</p>}
                {current.company && <p className="company">{current.company}</p>}
                {current.meta?.length > 0 && (
                  <ul className="chips">
                    {current.meta.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )}
                <pre className="description">{current.description || '没有存到职位描述。'}</pre>
                <a className="link" href={current.url} target="_blank" rel="noreferrer">
                  打开原页面
                </a>
              </>
            ) : (
              <p className="empty">选左边一条岗位看看。</p>
            )}
          </article>
        </div>
      )}

      {tab === 'resume' && (
        <div className="resume">
          {resume ? (
            <>
              <h2>{resume.name || '我的简历'}</h2>
              <p className="company">
                {[resume.phone, resume.email].filter(Boolean).join(' · ')} · 同步于 {formatTime(resume.syncedAt)}
              </p>
              {resume.sections?.length > 0 ? (
                resume.sections.map((section) => (
                  <section key={section.key}>
                    <h3>{section.label}</h3>
                    <pre className="description">{section.text}</pre>
                  </section>
                ))
              ) : (
                <pre className="description">{resume.text}</pre>
              )}
            </>
          ) : (
            <p className="empty">还没有简历快照，去浏览器里同步一次。</p>
          )}
        </div>
      )}

      {tab === 'chat' && <Chat />}

      {tab === 'models' && <Models />}

      {tab === 'agent' && <Agent />}

      {tab === 'connect' && (
        <div className="connect">
          <h2>扩展接入信息</h2>
          <p className="hint">扩展默认连 http://127.0.0.1:7382，不需要 token；对不上时改扩展选项里的地址。</p>
          <UpdateCard />

          <dl>
            <dt>接口地址</dt>
            <dd>{connection.baseUrl}</dd>
            <dt>数据库</dt>
            <dd className="mono">{connection.dbPath}</dd>
          </dl>
        </div>
      )}
    </div>
  )
}
