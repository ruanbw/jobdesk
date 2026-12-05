import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react'

/** 拼接类名的小工具 */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

const BUTTON_VARIANTS = {
  primary: 'bg-accent text-accent-fg font-medium hover:bg-accent-hover shadow-[var(--shadow-sm)]',
  ghost: 'border border-line-strong bg-canvas text-body hover:bg-surface2',
  subtle: 'text-muted hover:bg-surface2 hover:text-body',
  danger: 'border border-danger/30 bg-canvas text-danger hover:bg-danger-soft',
} as const

const BUTTON_SIZES = {
  sm: 'h-7 gap-1.5 rounded-md px-2.5 text-[13px]',
  md: 'h-8 gap-1.5 rounded-lg px-3.5 text-[14px]',
  icon: 'h-8 w-8 rounded-lg p-0',
} as const

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof BUTTON_VARIANTS
  size?: keyof typeof BUTTON_SIZES
}

export function Button({ variant = 'ghost', size = 'md', className, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      {...rest}
      className={cn(
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-colors duration-150 disabled:opacity-45 disabled:pointer-events-none',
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
      <span className="text-[13px] font-medium text-body2">{label}</span>
      {children}
      {hint && <span className="text-[12px] text-muted">{hint}</span>}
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
    <section className={cn('flex flex-col gap-3 rounded-xl border border-line bg-surface p-4', className)}>
      {children}
    </section>
  )
}

export function SettingGroup({
  title,
  description,
  children,
  className,
}: {
  title?: string
  description?: string
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('flex flex-col gap-2', className)}>
      {(title || description) && (
        <div className="flex flex-col gap-0.5 px-1">
          {title && <h3 className="text-[13px] font-semibold text-body2">{title}</h3>}
          {description && <p className="text-[13px] text-muted">{description}</p>}
        </div>
      )}
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        {children}
      </div>
    </section>
  )
}

export function SettingRow({
  title,
  description,
  control,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  control: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex items-center justify-between gap-4 px-4 py-3.5', className)}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[14px] font-medium text-body">{title}</span>
        {description && <span className="text-[13px] leading-snug text-muted">{description}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{control}</div>
    </div>
  )
}

export function Switch({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full border border-transparent transition-colors duration-150',
        checked ? 'bg-accent' : 'bg-line-strong',
        disabled && 'opacity-45',
      )}
    >
      <span
        className={cn(
          'pointer-events-none inline-block h-[16px] w-[16px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.22)] transition-transform duration-150',
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]',
        )}
      />
    </button>
  )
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
        'inline-flex min-w-[20px] items-center justify-center rounded-full px-2 py-0.5 text-[12px] font-medium leading-4 tabular-nums',
        styles,
        className,
      )}
    >
      {children}
    </span>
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

export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon?: ReactNode
  title?: string
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2.5 px-6 py-12 text-center', className)}>
      {icon && (
        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface text-muted">
          {icon}
        </div>
      )}
      {title && <p className="text-[15px] font-semibold text-body">{title}</p>}
      <p className="max-w-[38ch] text-[14px] leading-relaxed text-muted">{children}</p>
      {action && <div className="mt-1">{action}</div>}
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
    <div className={cn('flex items-center justify-between gap-3 text-[14px]', disabled && 'opacity-55')}>
      <span>{children}</span>
      <Switch checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  )
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cn('text-[13px] font-semibold text-body2', className)}>{children}</h3>
}

export function PageHeader({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <header className="flex items-start justify-between gap-4 border-b border-line pb-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-body">{title}</h2>
        {description && <p className="text-[14px] leading-relaxed text-muted">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </header>
  )
}
