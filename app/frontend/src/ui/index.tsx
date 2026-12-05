import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react'

/** 拼接类名的小工具 */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

const BUTTON_VARIANTS = {
  primary: 'bg-accent text-white hover:brightness-105',
  ghost: 'border border-line text-body hover:bg-surface2',
  danger: 'border border-line text-danger hover:bg-danger-soft',
} as const

const BUTTON_SIZES = {
  sm: 'px-2 py-0.5 text-xs',
  md: 'px-3.5 py-1.5 text-[13px]',
} as const

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof BUTTON_VARIANTS
  size?: keyof typeof BUTTON_SIZES
}

export function Button({ variant = 'ghost', size = 'md', className, ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      className={cn(
        'rounded-md transition-[filter,background-color] disabled:opacity-60',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
    />
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-muted">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  )
}

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={cn('w-full', className)} />
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cn('w-full resize-y', className)} />
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={cn('w-full', className)}>
      {children}
    </select>
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <section className={cn('flex flex-col gap-3 rounded-[10px] border border-line bg-surface p-3.5', className)}>
      {children}
    </section>
  )
}

export function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="min-w-[18px] rounded-full bg-accent-soft px-1.5 text-center text-[11px] leading-[17px] text-accent">
      {children}
    </span>
  )
}

export function Notice({ kind = 'error', children }: { kind?: 'error' | 'ok' | 'muted'; children: ReactNode }) {
  const tone = kind === 'error' ? 'text-danger' : kind === 'ok' ? 'text-accent' : 'text-muted'
  return <p className={cn('text-[12.5px]', tone)}>{children}</p>
}

export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 text-[13.5px] text-muted">
      <p>{children}</p>
      {action}
    </div>
  )
}

export function Toggle({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
}) {
  return (
    <label className={cn('flex items-center gap-2 text-[13px]', disabled ? 'opacity-60' : 'cursor-pointer')}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="h-[15px] w-[15px] accent-[var(--accent)]"
      />
      <span>{children}</span>
    </label>
  )
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">{children}</h3>
}
