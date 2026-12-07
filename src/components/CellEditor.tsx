import { useEffect, useRef } from 'react'
import { getModel, getRenderer, useEditorStore } from '../store/editorStore'
import { defaultHAlign } from '../core/format'

export function CellEditor() {
  const edit = useEditorStore((state) => state.edit)
  const rev = useEditorStore((state) => state.rev)
  const ref = useRef<HTMLTextAreaElement>(null)
  const renderer = getRenderer()

  useEffect(() => {
    if (!edit || edit.source !== 'cell') return
    const el = ref.current
    if (!el) return
    el.focus()
    const len = el.value.length
    el.setSelectionRange(len, len)
    // 只在切换到新单元格时聚焦，避免每次输入重置光标
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit?.r, edit?.c, edit?.source])

  if (!edit || edit.source !== 'cell' || !renderer) return null
  const model = getModel()
  const sheet = model.sheet
  const cell = sheet.get(edit.r, edit.c)
  const style = model.workbook.styles.get(cell?.s)
  const value = model.computedValue(sheet, edit.r, edit.c, cell ?? undefined)
  const isNumeric = typeof value === 'number'
  const align = style.hAlign ?? defaultHAlign(cell, isNumeric)
  const rect = renderer.cellRect(edit.r, edit.c)
  const zoom = renderer.zoom
  const fontSize = (style.fontSize ?? 13) * zoom
  const lines = Math.max(1, edit.value.split('\n').length)
  const width = Math.max(rect.w, 160)
  const height = Math.max(rect.h, Math.min(240, lines * (fontSize * 1.35) + 12))
  const left = Math.max(0, Math.min(rect.x, renderer.width - width - 2))
  const top = Math.max(0, Math.min(rect.y, renderer.height - Math.min(height, 240) - 2))

  const store = useEditorStore.getState()

  return (
    <textarea
      ref={ref}
      data-editor-overlay="true"
      className="cell-editor"
      style={{
        left,
        top,
        width,
        height,
        fontFamily: style.fontFamily ?? 'inherit',
        fontSize,
        fontWeight: style.bold ? 600 : 400,
        fontStyle: style.italic ? 'italic' : 'normal',
        textDecoration:
          [style.underline ? 'underline' : '', style.strike ? 'line-through' : ''].filter(Boolean).join(' ') || 'none',
        color: style.color ?? 'var(--grid-text)',
        textAlign: align,
        lineHeight: 1.35,
      }}
      value={edit.value}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => store.updateEdit(event.target.value)}
      onBlur={() => {
        const current = useEditorStore.getState().edit
        if (
          current &&
          current.r === edit.r &&
          current.c === edit.c &&
          current.source === 'cell'
        ) {
          useEditorStore.getState().commitEdit('none')
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.altKey) {
          event.preventDefault()
          useEditorStore.getState().commitEdit(event.shiftKey ? 'up' : 'down')
        } else if (event.key === 'Tab') {
          event.preventDefault()
          useEditorStore.getState().commitEdit(event.shiftKey ? 'left' : 'right')
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          useEditorStore.getState().cancelEdit()
        }
      }}
    />
  )
}
