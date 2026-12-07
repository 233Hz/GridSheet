import { useEffect, useRef, useState } from 'react'
import { cellLabel } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'

export function FormulaBar() {
  const rev = useEditorStore((state) => state.rev)
  const activeSheetId = useEditorStore((state) => state.activeSheetId)
  const edit = useEditorStore((state) => state.edit)
  const store = useEditorStore.getState()
  const model = getModel()
  const active = model.selection.active
  const label = cellLabel(active.r, active.c)
  const [nameDraft, setNameDraft] = useState(label)
  const nameRef = useRef<HTMLInputElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (document.activeElement !== nameRef.current) setNameDraft(label)
  }, [label, rev, activeSheetId])

  const value = edit ? edit.value : model.inputOf(model.sheet, active.r, active.c)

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
      <input
        ref={inputRef}
        className="formula-input"
        value={value}
        spellCheck={false}
        placeholder="输入内容，或以 = 开头使用公式，例如 =SUM(A1:A10)"
        onChange={(event) => {
          const next = event.target.value
          const current = useEditorStore.getState().edit
          if (current) store.updateEdit(next)
          else store.startEdit(active.r, active.c, next, 'formula-bar')
        }}
        onFocus={() => {
          const current = useEditorStore.getState().edit
          if (!current) store.startEdit(active.r, active.c, undefined, 'formula-bar')
        }}
        onBlur={() => {
          const current = useEditorStore.getState().edit
          if (current && current.source === 'formula-bar') store.commitEdit('none')
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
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
      />
      <span className="formula-hint">
        {edit ? 'Enter 确认 · Esc 取消' : '支持 =SUM(A1:A10) 等 Excel 公式'}
      </span>
    </div>
  )
}
