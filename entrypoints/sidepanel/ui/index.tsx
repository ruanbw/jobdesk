import type { ButtonHTMLAttributes, ReactNode } from 'react'

import { sourceMeta, tintColor } from '@/lib/jobdesk/sources.ts'

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

const VARIANTS = {
  primary: 'bg-accent text-accent-fg font-medium hover:bg-accent-hover shadow-[var(--shadow-sm)]',
  ghost: 'border border-line-strong bg-canvas text-body hover:bg-surface2',
  subtle: 'text-muted hover:bg-surface2 hover:text-body',
  danger: 'border border-danger/30 bg-canvas text-danger hover:bg-danger-soft',
} as const

const SIZES = {
  sm: 'h-7 gap-1.5 rounded-md px-2.5 text-[13px]',
  md: 'h-8 gap-1.5 rounded-lg px-3.5 text-[14px]',
  icon: 'h-8 w-8 rounded-lg p-0',
} as const

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof VARIANTS
  size?: keyof typeof SIZES
}

export function Button({ variant = 'ghost', size = 'md', className, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      {...rest}
      className={cn(
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-colors duration-150 disabled:pointer-events-none disabled:opacity-45',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
    />
  )
}

export function Notice({
  kind = 'error',
  children,
  className,
}: {
  kind?: 'error' | 'ok' | 'muted'
  children: ReactNode
  className?: string
}) {
  const styles = {
    error: 'border-danger/25 bg-danger-soft text-danger',
    ok: 'border-accent/25 bg-accent-soft text-accent',
    muted: 'border-line bg-surface text-muted',
  }[kind]

  return (
    <div className={cn('rounded-lg border px-3 py-2 text-[13px] leading-relaxed', styles, className)}>
      {children}
    </div>
  )
}

export function Hint({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('text-[13px] leading-relaxed text-muted', className)}>{children}</p>
}

export function Badge({
  children,
  tone = 'accent',
  className,
}: {
  children: ReactNode
  tone?: 'accent' | 'neutral' | 'success' | 'danger'
  className?: string
}) {
  const styles = {
    accent: 'bg-accent-soft text-accent',
    neutral: 'bg-surface2 text-muted',
    success: 'bg-success-soft text-success',
    danger: 'bg-danger-soft text-danger',
  }[tone]

  return (
    <span
      className={cn(
        'inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[12px] font-medium leading-4 tabular-nums',
        styles,
        className,
      )}
    >
      {children}
    </span>
  )
}

export function Description({ children, muted, className }: { children: ReactNode; muted?: boolean; className?: string }) {
  return (
    <div
      className={cn(
        'whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-3.5 text-[14px] leading-[1.68]',
        muted ? 'text-muted' : 'text-body',
        className,
      )}
    >
      {children}
    </div>
  )
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3.5', className)}>
      {children}
    </section>
  )
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn('text-[13px] font-semibold text-body2', className)}>{children}</h2>
}

/** 岗位来源角标：BOSS / 猎聘 / 智联，配色取各站品牌色 */
export function SourceBadge({ source, className }: { source?: string | null; className?: string }) {
  const meta = sourceMeta(source)
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 text-[11px] font-medium leading-[17px]',
        className,
      )}
      style={{
        color: meta.color,
        background: tintColor(meta.color, 0.12),
        borderColor: tintColor(meta.color, 0.3),
      }}
      title={`来源：${meta.label}`}
    >
      {meta.short}
    </span>
  )
}
