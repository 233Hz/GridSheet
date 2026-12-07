import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

interface ToolButtonProps {
  title: string
  active?: boolean
  disabled?: boolean
  onClick?: () => void
  children: ReactNode
  text?: string
  className?: string
}

export function ToolButton({
  title,
  active,
  disabled,
  onClick,
  children,
  text,
  className,
}: ToolButtonProps) {
  return (
    <button
      type="button"
      className={cx('tb-btn', text && 'tb-text', active && 'active', className)}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
      {text ? <span>{text}</span> : null}
    </button>
  )
}

interface DropdownProps {
  label?: string
  icon?: ReactNode
  variant?: 'toolbar' | 'ghost'
  align?: 'left' | 'right'
  width?: number
  children: ReactNode
  title?: string
  disabled?: boolean
  chevron?: boolean
}

export function Dropdown({
  label,
  icon,
  variant = 'toolbar',
  align = 'left',
  width,
  children,
  title,
  disabled,
  chevron = true,
}: DropdownProps) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (ref.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const toggle = () => {
    if (open) {
      setOpen(false)
      return
    }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (rect) {
      const menuWidth = width ?? 196
      let left = align === 'right' ? rect.right - menuWidth : rect.left
      left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8))
      let top = rect.bottom + 6
      if (top + 340 > window.innerHeight) {
        top = Math.max(8, rect.top - 6 - Math.min(340, window.innerHeight - 24))
      }
      setPosition({ left, top, width: menuWidth })
    }
    setOpen(true)
  }

  return (
    <div className="dropdown" ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        className={variant === 'toolbar' ? 'tb-btn tb-text' : 'ghost-btn'}
        title={title ?? label}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        aria-expanded={open}
      >
        {icon}
        {label ? <span>{label}</span> : null}
        {chevron ? <ChevronDown size={12} style={{ opacity: 0.55 }} /> : null}
      </button>
      {open && position
        ? createPortal(
            <div
              ref={menuRef}
              className={cx('menu-panel', align === 'right' && 'align-right')}
              style={{
                position: 'fixed',
                left: position.left,
                top: position.top,
                width: position.width,
                maxHeight: 'min(70vh, 420px)',
                overflowY: 'auto',
              }}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest('.menu-item')) setOpen(false)
              }}
            >
              {children}
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

interface MenuItemProps {
  icon?: ReactNode
  label: string
  shortcut?: string
  onClick?: () => void
  disabled?: boolean
}

export function MenuItem({ icon, label, shortcut, onClick, disabled }: MenuItemProps) {
  return (
    <button
      type="button"
      className="menu-item"
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      <span className="mi-icon">{icon}</span>
      <span className="mi-label">{label}</span>
      {shortcut ? <span className="mi-shortcut">{shortcut}</span> : null}
    </button>
  )
}

export function MenuSeparator() {
  return <div className="menu-sep" />
}

export function MenuTitle({ children }: { children: ReactNode }) {
  return <div className="menu-title">{children}</div>
}

interface ColorButtonProps {
  title: string
  color: string
  icon: ReactNode
  onChange: (color: string) => void
}

export function ColorButton({ title, color, icon, onChange }: ColorButtonProps) {
  const safe = /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#111111'
  return (
    <label className="tb-btn color-btn" title={title}>
      <span className="color-icon">{icon}</span>
      <span className="color-bar" style={{ background: color }} />
      <input
        type="color"
        value={safe}
        onChange={(event) => {
          onChange(event.target.value)
          event.target.blur()
        }}
        aria-label={title}
      />
    </label>
  )
}
