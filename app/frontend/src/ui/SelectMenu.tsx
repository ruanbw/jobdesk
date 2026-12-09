import {
  useCallback,
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

import { cn } from './index'
import { IconCheck, IconChevronDown, IconSearch, IconX } from './icons'

export interface MenuOption {
  value: string
  label: string
  description?: string
  group?: string
  badge?: string
  searchText?: string
}

interface SelectMenuProps {
  value: string
  options: MenuOption[]
  onChange: (value: string) => void
  placeholder?: string
  searchPlaceholder?: string
  searchable?: boolean
  disabled?: boolean
  align?: 'left' | 'right'
  variant?: 'ghost' | 'field'
  leadingIcon?: ReactNode
  emptyText?: string
  footer?: ReactNode
  title?: string
  className?: string
  menuClassName?: string
  minMenuWidth?: number
  maxMenuWidth?: number
  /** 受控展开（例如输入框里的 /model 命令直接拉起菜单）；不传时组件自己管理。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export default function SelectMenu({
  value,
  options,
  onChange,
  placeholder = '请选择',
  searchPlaceholder = '搜索…',
  searchable = false,
  disabled = false,
  align = 'left',
  variant = 'field',
  leadingIcon,
  emptyText = '没有可选项',
  footer,
  title,
  className,
  menuClassName,
  minMenuWidth = 200,
  maxMenuWidth = 360,
  open: controlledOpen,
  onOpenChange,
}: SelectMenuProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [controlledOpen, onOpenChange],
  )
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({})

  const listboxId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  const selected = useMemo(() => options.find((opt) => opt.value === value), [options, value])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter((opt) => {
      const hay = `${opt.label} ${opt.description ?? ''} ${opt.group ?? ''} ${opt.searchText ?? ''}`.toLowerCase()
      return hay.includes(q)
    })
  }, [options, query])

  const grouped = useMemo(() => {
    const groups: { title: string; items: { option: MenuOption; flatIndex: number }[] }[] = []
    const map = new Map<string, { title: string; items: { option: MenuOption; flatIndex: number }[] }>()
    filtered.forEach((option, flatIndex) => {
      const key = option.group ?? ''
      let bucket = map.get(key)
      if (!bucket) {
        bucket = { title: key, items: [] }
        map.set(key, bucket)
        groups.push(bucket)
      }
      bucket.items.push({ option, flatIndex })
    })
    return groups
  }, [filtered])

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const gap = 6
    const estimatedHeight = 290
    const spaceBelow = window.innerHeight - rect.bottom - 12
    const spaceAbove = rect.top - 12
    const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow

    const width = Math.min(maxMenuWidth, Math.max(minMenuWidth, rect.width))
    let left = align === 'right' ? rect.right - width : rect.left
    left = Math.max(10, Math.min(left, window.innerWidth - width - 10))

    if (openUpward) {
      setMenuStyle({
        position: 'fixed',
        left,
        bottom: window.innerHeight - rect.top + gap,
        width,
        maxHeight: Math.min(340, Math.max(160, spaceAbove - gap)),
      })
    } else {
      setMenuStyle({
        position: 'fixed',
        left,
        top: rect.bottom + gap,
        width,
        maxHeight: Math.min(340, Math.max(160, Math.min(estimatedHeight + 80, spaceBelow - gap))),
      })
    }
  }, [align, maxMenuWidth, minMenuWidth])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
  }, [open, updatePosition, filtered.length])

  useEffect(() => {
    if (!open) return
    setQuery('')
    const selectedIdx = filtered.findIndex((opt) => opt.value === value)
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0)
    if (searchable) {
      requestAnimationFrame(() => searchRef.current?.focus())
    }
  }, [open, searchable]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0))
      } else if (event.key === 'Enter' && filtered[activeIndex]) {
        event.preventDefault()
        onChange(filtered[activeIndex].value)
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    const onResize = () => updatePosition()
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
    }
  }, [open, filtered, activeIndex, onChange, updatePosition])

  const close = () => {
    setOpen(false)
    setQuery('')
  }

  const pick = (nextValue: string) => {
    onChange(nextValue)
    close()
    triggerRef.current?.focus()
  }

  const triggerStyles =
    variant === 'ghost'
      ? cn(
          'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors duration-150',
          open ? 'bg-surface2 text-body' : 'text-body2 hover:bg-surface2/80 hover:text-body',
          disabled && 'pointer-events-none opacity-45',
        )
      : cn(
          'flex h-9 w-full items-center justify-between gap-2 rounded-xl bg-surface2/75 px-3 text-[13.5px] transition-all duration-150',
          open
            ? 'bg-canvas ring-2 ring-accent/25'
            : 'hover:bg-surface2',
          disabled && 'pointer-events-none opacity-45',
        )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-activedescendant={open && filtered[activeIndex] ? `${listboxId}-opt-${filtered[activeIndex].value}` : undefined}
        disabled={disabled}
        title={title}
        onClick={() => {
          if (open) close()
          else {
            setQuery('')
            setOpen(true)
          }
        }}
        className={cn(triggerStyles, className)}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {leadingIcon && <span className="shrink-0 text-muted">{leadingIcon}</span>}
          <span className={cn('truncate', !selected && 'text-muted')}>
            {selected ? selected.label : placeholder}
          </span>
        </span>
        <IconChevronDown
          size={14}
          className={cn('shrink-0 text-muted transition-transform duration-150', open && 'rotate-180 text-body')}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            style={menuStyle}
            className={cn('ui-popover z-[100] flex flex-col overflow-hidden rounded-xl p-1.5', menuClassName)}
          >
            {searchable && (
              <div className="relative mb-1 flex shrink-0 items-center">
                <IconSearch size={14} className="pointer-events-none absolute left-2.5 text-muted" />
                <input
                  ref={searchRef}
                  aria-label="搜索选项"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setActiveIndex(0)
                  }}
                  placeholder={searchPlaceholder}
                  className="h-8 w-full rounded-lg bg-surface2/75 pl-8 pr-7 text-[13px] text-body placeholder:text-muted/70 focus:bg-surface2 focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => {
                      setQuery('')
                      setActiveIndex(0)
                      searchRef.current?.focus()
                    }}
                    className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-body"
                  >
                    <IconX size={12} />
                  </button>
                )}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto">
              {filtered.length === 0 ? (
                <div className="px-3 py-5 text-center text-[13px] text-muted">{emptyText}</div>
              ) : (
                grouped.map((group, groupIndex) => (
                  <div key={group.title || `group-${groupIndex}`} className={cn(groupIndex > 0 && 'mt-1 pt-1')}>
                    {group.title && (
                      <div className="px-2.5 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-muted/85">
                        {group.title}
                      </div>
                    )}
                    {group.items.map(({ option, flatIndex }) => {
                      const isSelected = option.value === value
                      const isActive = flatIndex === activeIndex
                      return (
                        <button
                          key={option.value}
                          id={`${listboxId}-opt-${option.value}`}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseEnter={() => setActiveIndex(flatIndex)}
                          onClick={() => pick(option.value)}
                          className={cn(
                            'flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-100',
                            isActive ? 'bg-surface2 text-body' : 'text-body2',
                          )}
                        >
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className={cn('truncate text-[13px]', isSelected && 'font-medium text-body')}>
                                {option.label}
                              </span>
                              {option.badge && (
                                <span className="shrink-0 rounded bg-accent-soft px-1.5 py-0.2 text-[10.5px] font-medium text-accent">
                                  {option.badge}
                                </span>
                              )}
                            </div>
                            {option.description && (
                              <span className="truncate font-mono text-[11.5px] text-muted">{option.description}</span>
                            )}
                          </div>
                          {isSelected && <IconCheck size={14} className="shrink-0 text-accent" />}
                        </button>
                      )
                    })}
                  </div>
                ))
              )}
            </div>

            {footer && (
              <div
                onClick={close}
                className="mt-1 shrink-0 border-t border-line/60 pt-1"
              >
                {footer}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
