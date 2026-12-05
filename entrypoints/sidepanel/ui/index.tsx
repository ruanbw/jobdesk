import type { ButtonHTMLAttributes, ReactNode } from 'react'

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

const VARIANTS = {
  primary: 'bg-accent text-white hover:brightness-105',
  ghost: 'border border-line text-body hover:bg-surface2',
  danger: 'border border-line text-danger hover:bg-danger-soft',
} as const

const SIZES = {
  sm: 'px-2 py-0.5 text-xs',
  md: 'px-3 py-1.5 text-[13px]',
} as const

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof VARIANTS
  size?: keyof typeof SIZES
}

export function Button({ variant = 'ghost', size = 'md', className, ...rest }: ButtonProps) {
  return <button {...rest} className={cn('rounded-md disabled:opacity-60', VARIANTS[variant], SIZES[size], className)} />
}

export function Notice({ kind = 'error', children }: { kind?: 'error' | 'ok' | 'muted'; children: ReactNode }) {
  const tone = kind === 'error' ? 'text-danger' : kind === 'ok' ? 'text-accent' : 'text-muted'
  return <p className={cn('text-[12.5px]', tone)}>{children}</p>
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted">{children}</p>
}

export function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="min-w-[18px] rounded-full bg-accent-soft px-1.5 text-center text-[11px] leading-[18px] text-accent">
      {children}
    </span>
  )
}

export function Description({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return (
    <div
      className={cn(
        'whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3 text-[13.5px] leading-relaxed',
        muted && 'text-muted',
      )}
    >
      {children}
    </div>
  )
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('flex flex-col gap-2 rounded-lg border border-line bg-surface p-3', className)}>{children}</section>
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{children}</h2>
}
