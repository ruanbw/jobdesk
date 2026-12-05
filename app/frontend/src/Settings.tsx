import { useState } from 'react'

import Agent from './Agent'
import Connect from './Connect'
import Models from './Models'
import UpdateCard from './UpdateCard'
import Appearance from './Appearance'
import { cn } from './ui'

const SECTIONS = [
  { key: 'providers', label: '提供商' },
  { key: 'agent', label: 'Agent' },
  { key: 'appearance', label: '外观' },
  { key: 'connect', label: '接入' },
  { key: 'update', label: '更新' },
] as const

type Section = (typeof SECTIONS)[number]['key']

export default function Settings({ connection }: { connection: Record<string, string | undefined> }) {
  const [section, setSection] = useState<Section>('providers')

  return (
    <div className="flex min-h-0 flex-1">
      <nav className="flex w-[168px] shrink-0 flex-col gap-0.5 border-r border-line p-2.5">
        {SECTIONS.map((item) => (
          <button
            key={item.key}
            onClick={() => setSection(item.key)}
            className={cn(
              'rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors',
              section === item.key ? 'bg-surface2 text-body' : 'text-muted hover:text-body',
            )}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {section === 'providers' && <Models />}
        {section === 'agent' && <Agent />}
        {section === 'appearance' && <Appearance />}
        {section === 'connect' && (
          <div className="flex flex-col gap-3.5 px-6 pb-8 pt-5">
            <Connect connection={connection} />
          </div>
        )}
        {section === 'update' && (
          <div className="flex flex-col gap-3.5 px-6 pb-8 pt-5">
            <UpdateCard />
          </div>
        )}
      </div>
    </div>
  )
}
