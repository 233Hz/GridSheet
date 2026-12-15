import { useEffect, useRef, useState } from 'react'
import { cellLabel } from '../core/types'
import { getModel, onEditCaret, syncEditSelection, useEditorStore } from '../store/editorStore'
import { FormulaSuggest, useFormulaAutocomplete } from './FormulaSuggest'

export function FormulaBar() {
  const rev = useEditorStore((state) => state.rev)
  const activeSheetId = useEditorStore((state) => state.activeSheetId)
  const edit = useEditorStore((state) => state.edit)
  const store = useEditorStore.getState()
  const model = getModel()
  const active = model.selection.active
  const label = cellLabel(active.r, active.c)
  const [nameDraft, setNameDraft] = useState(label)
  const [caret, setCaret] = useState<number | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const acceptSuggestion = (next: string, nextCaret: number) => {
    const current = useEditorStore.getState().edit
    if (current) store.updateEdit(next)
    else store.startEdit(active.r, active.c, next, 'formula-bar')
    setCaret(nextCaret)
    syncEditSelection(nextCaret)
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(nextCaret, nextCaret)
    })
  }

  useEffect(
    () =>
      onEditCaret((caret) => {
        if (useEditorStore.getState().edit?.source !== 'formula-bar') return
        setCaret(caret)
        syncEditSelection(caret)
        requestAnimationFrame(() => {
          const input = inputRef.current
          if (!input) return
          input.focus()
          input.setSelectionRange(caret, caret)
        })
      }),
    [],
  )

  const autocomplete = useFormulaAutocomplete({
    value: edit && edit.source === 'formula-bar' ? edit.value : '',
    caret,
    anchor: inputRef,
    accept: acceptSuggestion,
  })

  useEffect(() => {
    if (document.activeElement !== nameRef.current) setNameDraft(label)
  }, [label, rev, activeSheetId])

  const value = edit ? edit.value : model.inputOf(model.sheet, active.r, active.c)

  // 切换到其他单元格时把长内容滚回顶部，避免沿用上一个单元格的滚动位置
  useEffect(() => {
    const input = inputRef.current
    if (!input || document.activeElement === input) return
    input.scrollTop = 0
  }, [label, rev, activeSheetId])

  return (
    <div className="formula-bar">
      <input
        ref={nameRef}
        className="name-box"
        value={nameDraft}
        spellCheck={false}
        title="名称框：输入 A1 或 A1:C8 跳转"
        onChange={(event) => setNameDraft(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={() => setNameDraft(label)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            store.jumpTo(nameDraft)
            nameRef.current?.blur()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            setNameDraft(label)
            nameRef.current?.blur()
          }
        }}
      />
      <button
        type="button"
        className="fx-btn"
        title="插入公式"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          store.startEdit(active.r, active.c, '=', 'formula-bar')
          requestAnimationFrame(() => inputRef.current?.focus())
        }}
      >
        fx
      </button>
      <span className="formula-divider" />
      <div
        className="formula-editor"
        onMouseDown={(event) => {
          if (event.target === inputRef.current) return
          event.preventDefault()
          inputRef.current?.focus()
        }}
      >
        <div className="formula-field">
          <textarea
            ref={inputRef}
            className="formula-input"
            value={value}
            rows={3}
            spellCheck={false}
            placeholder="输入内容，或以 = 开头使用公式，例如 =SUM(A1:A10)"
            onChange={(event) => {
              const next = event.target.value
              const current = useEditorStore.getState().edit
              if (current) store.updateEdit(next)
              else store.startEdit(active.r, active.c, next, 'formula-bar')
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
            onFocus={() => {
              const current = useEditorStore.getState().edit
              if (!current) store.startEdit(active.r, active.c, undefined, 'formula-bar')
              const caretNow = inputRef.current?.selectionStart ?? null
              setCaret(caretNow)
              if (caretNow !== null) syncEditSelection(caretNow)
            }}
            onBlur={() => {
              const current = useEditorStore.getState().edit
              if (current && current.source === 'formula-bar') store.commitEdit('none')
            }}
            onKeyDown={(event) => {
              if (autocomplete.onKeyDown(event)) return
              if (event.key === 'Enter' && event.altKey) {
                // Alt+Enter 在公式栏内换行（普通 Enter 仍为确认）
                event.preventDefault()
                const start = event.currentTarget.selectionStart ?? value.length
                const end = event.currentTarget.selectionEnd ?? start
                const next = value.slice(0, start) + '\n' + value.slice(end)
                const current = useEditorStore.getState().edit
                if (current) store.updateEdit(next)
                else store.startEdit(active.r, active.c, next, 'formula-bar')
                const caretNext = start + 1
                setCaret(caretNext)
                syncEditSelection(caretNext)
                requestAnimationFrame(() => {
                  inputRef.current?.setSelectionRange(caretNext, caretNext)
                })
              } else if (event.key === 'Enter') {
                event.preventDefault()
                store.commitEdit(event.shiftKey ? 'up' : 'down')
              } else if (event.key === 'Tab') {
                event.preventDefault()
                store.commitEdit(event.shiftKey ? 'left' : 'right')
              } else if (event.key === 'Escape') {
                event.preventDefault()
                store.cancelEdit()
              }
            }}
          ></textarea>
        </div>
        <span className="formula-hint">
          {autocomplete.items.length
            ? '↑↓ 选择 · Enter 插入 · Esc 关闭'
            : edit
              ? 'Enter 确认 · Alt+Enter 换行 · Esc 取消'
              : '支持 =SUM(A1:A10) 等 Excel 公式'}
        </span>
      </div>
      <FormulaSuggest {...autocomplete} />
    </div>
  )
}
