import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PaintBucket } from 'lucide-react'
import { cx } from './ui'

const THEME_BASES = [
  '#ffffff',
  '#000000',
  '#e7e6e6',
  '#44546a',
  '#4472c4',
  '#ed7d31',
  '#a5a5a5',
  '#ffc000',
  '#5b9bd5',
  '#70ad47',
]

const STANDARD_COLORS = [
  '#c00000',
  '#ff0000',
  '#ffc000',
  '#ffff00',
  '#92d050',
  '#00b050',
  '#00b0f0',
  '#0070c0',
  '#002060',
  '#7030a0',
]

const SHADES = [0.82, 0.58, 0.3, -0.25, -0.5]

function mix(hex: string, target: number, amount: number): string {
  const value = hex.replace('#', '')
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return hex
  const channels = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16))
  const out = channels.map((channel) => {
    const next = channel + (target - channel) * amount
    return Math.max(0, Math.min(255, Math.round(next)))
      .toString(16)
      .padStart(2, '0')
  })
  return '#' + out.join('')
}

function shade(hex: string, amount: number): string {
  return amount >= 0 ? mix(hex, 255, amount) : mix(hex, 0, -amount)
}

interface ColorMenuProps {
  kind: 'text' | 'fill'
  color: string | undefined
  onPick: (color: string | undefined) => void
}

export function ColorMenu({ kind, color, onPick }: ColorMenuProps) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return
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
      const coarse = window.matchMedia?.('(pointer: coarse)').matches
      const width = Math.min(coarse ? 300 : 236, window.innerWidth - 16)
      const height = coarse ? 360 : 300
      let left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
      let top = rect.bottom + 6
      if (top + height > window.innerHeight) top = Math.max(8, rect.top - height - 6)
      setPosition({ left, top })
    }
    setOpen(true)
  }

  const pick = (value: string | undefined) => {
    onPick(value)
    setOpen(false)
  }

  const swatch = (value: string, title?: string) => {
    const selected = (color ?? '').toLowerCase() === value.toLowerCase()
    return (
      <button
        key={value}
        type="button"
        className={cx('color-swatch', selected && 'selected')}
        style={{ background: value }}
        title={title ?? value}
        onClick={() => pick(value)}
      />
    )
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tb-btn color-menu-trigger"
        title={kind === 'text' ? '文字颜色' : '填充颜色'}
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggle}
      >
        <span className="color-icon">
          {kind === 'text' ? (
            <span className="text-color-letter">A</span>
          ) : (
            <PaintBucket size={14} />
          )}
        </span>
        <span
          className={cx(
            'color-bar',
            !color && kind === 'fill' && 'empty',
            !color && kind === 'text' && 'auto',
          )}
          style={color ? { background: color } : undefined}
        />
      </button>
      {open && position
        ? createPortal(
            <div
              ref={panelRef}
              className="color-panel"
              style={{
                left: position.left,
                top: position.top,
                width: Math.min(
                  window.matchMedia?.('(pointer: coarse)').matches ? 300 : 236,
                  window.innerWidth - 16,
                ),
              }}
            >
              <div className="color-panel-title">{kind === 'text' ? '文字颜色' : '填充颜色'}</div>
              <div className="color-panel-actions">
                <button
                  type="button"
                  className="color-auto"
                  onClick={() => pick(undefined)}
                  title={kind === 'text' ? '自动颜色' : '无填充'}
                >
                  <span className={cx('color-swatch', 'auto-swatch', kind === 'fill' && 'no-fill')} />
                  {kind === 'text' ? '自动' : '无填充'}
                </button>
                <label className="color-custom" title="自定义颜色">
                  <input
                    type="color"
                    value={/^#[0-9a-fA-F]{6}$/.test(color ?? '') ? (color as string) : '#111111'}
                    onChange={(event) => pick(event.target.value)}
                  />
                  自定义…
                </label>
              </div>
              <div className="color-panel-label">主题颜色</div>
              <div className="color-grid">
                {SHADES.map((amount) =>
                  THEME_BASES.map((base) => swatch(shade(base, amount))),
                )}
              </div>
              <div className="color-panel-label">标准颜色</div>
              <div className="color-grid standard">
                {STANDARD_COLORS.map((value) => swatch(value))}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
