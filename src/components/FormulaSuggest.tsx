import { useEffect, useMemo, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { getModel, useEditorStore } from '../store/editorStore'
import { applyFormulaSuggestion, formulaSuggestions } from '../core/formulaSuggest'
import type { FormulaFunction } from '../core/formulaSuggest'

interface AutocompleteOptions {
  value: string
  caret: number | null
  anchor: RefObject<HTMLElement | null>
  accept: (value: string, caret: number) => void
}

export interface FormulaAutocomplete {
  items: FormulaFunction[]
  active: number
  anchor: RefObject<HTMLElement | null>
  onPick: (index: number) => void
  onHover: (index: number) => void
  onKeyDown: (event: ReactKeyboardEvent) => boolean
}

/** 公式函数补全状态：输入、键盘选择与插入逻辑 */
export function useFormulaAutocomplete({
  value,
  caret,
  anchor,
  accept,
}: AutocompleteOptions): FormulaAutocomplete {
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [suppressed, setSuppressed] = useState<string | null>(null)
  const pointing = useEditorStore((state) => state.editPointing)
  const model = getModel()
  const functions = model.engine.functions()
  const pos = caret ?? value.length
  const context = useMemo(
    () => formulaSuggestions(functions, value, pos),
    [functions, value, pos],
  )
  const signature = `${value}\u0000${pos}`

  useEffect(() => {
    setDismissed(false)
    setActive(0)
  }, [value, caret])

  useEffect(() => {
    if (context && active >= context.items.length) setActive(0)
  }, [context, active])

  const items =
    context && !dismissed && !pointing && signature !== suppressed ? context.items : []

  const pick = (index: number) => {
    if (!context) return
    const item = items[index]
    if (!item) return
    const next = applyFormulaSuggestion(value, context, item.name)
    setSuppressed(`${next.value}\u0000${next.caret}`)
    accept(next.value, next.caret)
  }

  const onKeyDown = (event: ReactKeyboardEvent): boolean => {
    if (!items.length) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setActive((current) => (current + delta + items.length) % items.length)
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      pick(active)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setDismissed(true)
      return true
    }
    return false
  }

  return {
    items,
    active,
    anchor,
    onPick: pick,
    onHover: setActive,
    onKeyDown,
  }
}

interface FormulaSuggestProps extends Pick<FormulaAutocomplete, 'items' | 'active' | 'anchor' | 'onPick' | 'onHover'> {}

/** 浮层函数建议列表 */
export function FormulaSuggest({ items, active, anchor, onPick, onHover }: FormulaSuggestProps) {
  if (!items.length) return null
  const element = anchor.current
  if (!element) return null
  const rect = element.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.visualViewport?.height ?? window.innerHeight
  const width = Math.min(460, Math.max(260, rect.width), Math.max(200, vw - 16))
  const height = Math.min(420, items.length * 34 + 96, Math.max(160, vh - 16))
  let top = rect.bottom + 4
  if (top + height > vh - 8) {
    top = Math.max(8, rect.top - height - 4)
  }
  const left = Math.max(8, Math.min(rect.left, vw - width - 8))
  const current = items[active] ?? items[0]

  return createPortal(
    <div
      className="formula-suggest"
      style={{ left, top, width }}
      role="listbox"
      aria-label="公式函数建议"
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="formula-suggest-head">
        <span>函数建议</span>
        <span>↑↓ 选择 · Enter 插入</span>
      </div>
      <div className="formula-suggest-list">
        {items.map((item, index) => (
          <button
            key={item.name}
            type="button"
            role="option"
            aria-selected={index === active}
            className={`formula-suggest-item${index === active ? ' active' : ''}`}
            onMouseEnter={() => onHover(index)}
            onMouseDown={(event) => {
              event.preventDefault()
              onPick(index)
            }}
          >
            <span className="formula-suggest-name">{item.name}</span>
            <span className="formula-suggest-desc">{item.description}</span>
          </button>
        ))}
      </div>
      <div className="formula-suggest-detail">
        <div className="formula-suggest-detail-label">
          <span>示例</span>
          <span>{current?.category}</span>
        </div>
        <code title={current?.example}>{current?.example ?? '暂无示例'}</code>
      </div>
    </div>,
    document.body,
  )
}
