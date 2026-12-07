import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'

import { sourceMeta, tintColor } from './sources'

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

const BUTTON_VARIANTS = {
  primary: 'bg-accent text-accent-fg font-medium hover:bg-accent-hover shadow-[var(--shadow-xs)] active:scale-[0.985]',
  ghost: 'bg-surface2/80 text-body font-medium hover:bg-surface-hover active:scale-[0.985]',
  subtle: 'text-muted hover:bg-surface2/80 hover:text-body active:scale-[0.985]',
  danger: 'bg-danger-soft text-danger font-medium hover:bg-danger/15 active:scale-[0.985]',
} as const

const BUTTON_SIZES = {
  sm: 'h-7 gap-1.5 rounded-lg px-2.5 text-[13px]',
  md: 'h-8 gap-1.5 rounded-lg px-3.5 text-[13.5px]',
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
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-all duration-150 disabled:pointer-events-none disabled:opacity-40',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
    />
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  // 用 span + aria-labelledby 而不是 <label>：children 可能是自定义控件（SelectMenu 等
  // 渲染成按钮），<label> 关联不到，靠 aria-labelledby 才能把标题传给内部输入框。
  const labelId = useId()
  const control =
    isValidElement(children) && !Array.isArray(children)
      ? cloneElement(children as ReactElement<{ 'aria-labelledby'?: string }>, {
          'aria-labelledby': labelId,
        })
      : children

  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-[13px] font-medium text-body2">
        {label}
      </span>
      {control}
      {hint && <span className="text-[12px] text-muted">{hint}</span>}
    </div>
  )
}

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={cn('ui-field-input w-full', className)} />
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cn('ui-field-input w-full resize-y', className)} />
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={cn('ui-field-input w-full', className)}>
      {children}
    </select>
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <section className={cn('flex flex-col gap-3 rounded-2xl bg-surface p-5', className)}>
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
    <section className={cn('flex flex-col gap-2.5', className)}>
      {(title || description) && (
        <div className="flex flex-col gap-0.5 px-1">
          {title && <h3 className="text-[13px] font-semibold text-body2">{title}</h3>}
          {description && <p className="text-[13px] text-muted">{description}</p>}
        </div>
      )}
      <div className="divide-y divide-line/65 overflow-hidden rounded-2xl bg-surface">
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
    <div className={cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5', className)}>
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
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors duration-200',
        checked ? 'bg-accent' : 'bg-line-strong/85 hover:bg-muted/45',
        disabled && 'opacity-40',
      )}
    >
      <span
        className={cn(
          'pointer-events-none inline-block h-[16px] w-[16px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.22)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]',
          checked ? 'translate-x-[19px]' : 'translate-x-[3px]',
        )}
      />
    </button>
  )
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  disabled,
  className,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
  className?: string
}) {
  return (
    <div
      role="group"
      className={cn(
        'inline-flex items-center gap-1 rounded-xl bg-surface2/80 p-1',
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              'flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] transition-all duration-150',
              active
                ? 'bg-canvas font-medium text-body shadow-[var(--shadow-xs)]'
                : 'text-muted hover:text-body',
            )}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

/** 轻量两段式确认按钮：替代原生 window.confirm，不打断窗口心流 */
export function ConfirmButton({
  onConfirm,
  children,
  confirmLabel = '确认删除',
  title,
  ariaLabel,
  className,
  confirmClassName,
  disabled,
}: {
  onConfirm: () => void
  children: ReactNode
  confirmLabel?: string
  title?: string
  ariaLabel?: string
  className?: string
  confirmClassName?: string
  disabled?: boolean
}) {
  const [armed, setArmed] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const arm = () => {
    setArmed(true)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setArmed(false), 3200)
  }

  if (armed) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          clearTimeout(timerRef.current)
          setArmed(false)
          onConfirm()
        }}
        onBlur={() => {
          clearTimeout(timerRef.current)
          setArmed(false)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            clearTimeout(timerRef.current)
            setArmed(false)
          }
        }}
        className={cn(
          'inline-flex h-6 shrink-0 items-center justify-center rounded-md bg-danger px-2 text-[11.5px] font-medium text-white shadow-[var(--shadow-xs)] transition-all hover:bg-danger/90',
          confirmClassName,
        )}
      >
        {confirmLabel}
      </button>
    )
  }

  return (
    <button
      type="button"
      title={title}
      aria-label={ariaLabel ?? title}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation()
        arm()
      }}
      className={className}
    >
      {children}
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
        'inline-flex min-w-[20px] items-center justify-center whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-medium leading-4 tabular-nums',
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
    error: 'bg-danger-soft text-danger',
    ok: 'bg-accent-soft text-accent',
    muted: 'bg-surface2/80 text-muted',
  }[kind]

  return (
    <div
      // 异步结果（保存/导入/导出失败）原本只靠颜色传达，读屏完全听不到
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live={kind === 'error' ? 'assertive' : 'polite'}
      className={cn('rounded-xl px-3.5 py-2.5 text-[13px] leading-relaxed', styles, className)}
    >
      {children}
    </div>
  )
}

export function EmptyState({
  icon,
  bareIcon,
  title,
  children,
  action,
  className,
}: {
  icon?: ReactNode
  bareIcon?: boolean
  title?: string
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 px-6 py-12 text-center', className)}>
      {icon &&
        (bareIcon ? (
          <div className="mb-1 flex items-center justify-center">{icon}</div>
        ) : (
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-surface2/80 text-muted">
            {icon}
          </div>
        ))}
      {title && <p className="text-[16px] font-semibold tracking-[-0.015em] text-body">{title}</p>}
      <p className="max-w-[40ch] text-[13.5px] leading-relaxed text-muted">{children}</p>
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
    <header className="flex items-start justify-between gap-4 pb-1">
      <div className="flex flex-col gap-1">
        <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-body">{title}</h2>
        {description && <p className="text-[13.5px] leading-relaxed text-muted">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </header>
  )
}

/** 岗位来源角标：BOSS / 猎聘 / 智联，配色取各站品牌色 */
export function SourceBadge({ source, className }: { source?: string | null; className?: string }) {
  const meta = sourceMeta(source)
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 text-[10.5px] font-medium leading-4',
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
