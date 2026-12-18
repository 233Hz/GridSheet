import { useEffect, useRef, useState } from 'react'
import {
  getModel,
  getRenderer,
  onEditCaret,
  syncEditSelection,
  useEditorStore,
} from '../store/editorStore'
import { defaultHAlign } from '../core/format'
import { FormulaSuggest, useFormulaAutocomplete } from './FormulaSuggest'

export function CellEditor() {
  const edit = useEditorStore((state) => state.edit)
  const rev = useEditorStore((state) => state.rev)
  const ref = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState<number | null>(null)
  const [, setViewportTick] = useState(0)
  const renderer = getRenderer()

  // 软键盘弹出 / 窗口缩放时重新保证编辑中的单元格可见，避免输入框被键盘或视口裁掉
  useEffect(() => {
    if (!edit || edit.source !== 'cell') return
    const bump = () => {
      requestAnimationFrame(() => {
        const current = getRenderer()
        if (!current) return
        current.ensureVisible(edit.r, edit.c)
        setViewportTick((value) => value + 1)
      })
    }
    window.addEventListener('resize', bump)
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', bump)
    return () => {
      window.removeEventListener('resize', bump)
      viewport?.removeEventListener('resize', bump)
    }
  }, [edit?.r, edit?.c, edit?.source])

  useEffect(() => {
    if (!edit || edit.source !== 'cell') return
    const el = ref.current
    if (!el) return
    el.focus()
    const len = el.value.length
    el.setSelectionRange(len, len)
    setCaret(len)
    syncEditSelection(len)
    // 只在切换到新单元格时聚焦，避免每次输入重置光标
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit?.r, edit?.c, edit?.source])

  useEffect(
    () =>
      onEditCaret((caret) => {
        if (useEditorStore.getState().edit?.source !== 'cell') return
        setCaret(caret)
        syncEditSelection(caret)
        requestAnimationFrame(() => {
          const el = ref.current
          if (!el) return
          el.focus()
          el.setSelectionRange(caret, caret)
        })
      }),
    [],
  )

  const acceptSuggestion = (next: string, nextCaret: number) => {
    useEditorStore.getState().updateEdit(next)
    setCaret(nextCaret)
    syncEditSelection(nextCaret)
    requestAnimationFrame(() => {
      const el = ref.current
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCaret, nextCaret)
    })
  }

  const autocomplete = useFormulaAutocomplete({
    value: edit && edit.source === 'cell' ? edit.value : '',
    caret,
    anchor: ref,
    accept: acceptSuggestion,
  })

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
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
  // iOS 聚焦小于 16px 的输入框会自动放大页面；触屏下编辑框字号至少 16px 以避免页面跳动
  const baseFontSize = (style.fontSize ?? 13) * zoom
  const fontSize = coarse ? Math.max(baseFontSize, 16) : baseFontSize
  const lines = Math.max(1, edit.value.split('\n').length)
  const width = Math.min(
    Math.max(rect.w, coarse ? 200 : 160),
    Math.max(120, renderer.width - 2),
  )
  const height = Math.max(rect.h, Math.min(240, lines * (fontSize * 1.35) + 12))
  const left = Math.max(0, Math.min(rect.x, renderer.width - width - 2))
  const top = Math.max(0, Math.min(rect.y, renderer.height - Math.min(height, 240) - 2))

  const store = useEditorStore.getState()

  return (
    <>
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
        onChange={(event) => {
          store.updateEdit(event.target.value)
          setCaret(event.target.selectionStart)
          syncEditSelection(event.target.selectionStart ?? 0, event.target.selectionEnd ?? 0)
        }}
        onSelect={(event) => {
          setCaret(event.currentTarget.selectionStart)
          syncEditSelection(
            event.currentTarget.selectionStart ?? 0,
            event.currentTarget.selectionEnd ?? 0,
          )
        }}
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
          if (autocomplete.onKeyDown(event)) return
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
      <FormulaSuggest {...autocomplete} />
    </>
  )
}
