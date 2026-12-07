import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { getModel, useEditorStore } from '../store/editorStore'
import { cx } from './ui'

const TAB_COLORS = ['#111111', '#444444', '#666666', '#999999', '#cccccc', '#e5e5e5']

export function SheetTabs() {
  useEditorStore((state) => state.rev)
  const activeSheetId = useEditorStore((state) => state.activeSheetId)
  const model = getModel()
  const store = useEditorStore.getState()
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [dragIndex, setDragIndex] = useState<number | null>(null)

  useEffect(() => {
    if (renaming && !model.workbook.sheetById(renaming)) setRenaming(null)
  }, [renaming, model])

  const startRename = (id: string, name: string) => {
    setRenaming(id)
    setDraft(name)
  }

  const commitRename = () => {
    if (!renaming) return
    if (draft.trim()) store.renameSheet(renaming, draft.trim())
    setRenaming(null)
  }

  return (
    <div className="tabs-bar">
      {model.workbook.sheets.map((sheet, index) => {
        const active = sheet.id === activeSheetId
        if (renaming === sheet.id) {
          return (
            <div key={sheet.id} className={cx('sheet-tab', active && 'active')}>
              <input
                className="tab-name-input"
                autoFocus
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commitRename}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitRename()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setRenaming(null)
                  }
                }}
              />
            </div>
          )
        }
        return (
          <div
            key={sheet.id}
            className={cx('sheet-tab', active && 'active')}
            onClick={() => store.selectSheet(sheet.id)}
            onDoubleClick={() => startRename(sheet.id, sheet.name)}
            title={`${sheet.name} · 双击重命名，拖拽排序`}
            data-index={index}
            draggable
            onDragStart={(event) => {
              setDragIndex(index)
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', sheet.id)
            }}
            onDragOver={(event) => {
              if (dragIndex !== null) event.preventDefault()
            }}
            onDrop={(event) => {
              event.preventDefault()
              if (dragIndex !== null && dragIndex !== index) {
                store.reorderSheet(dragIndex, index)
              }
              setDragIndex(null)
            }}
            onDragEnd={() => setDragIndex(null)}
            style={dragIndex === index ? { opacity: 0.55 } : undefined}
          >
            <input
              type="color"
              className="tab-color"
              value={sheet.color ?? TAB_COLORS[index % TAB_COLORS.length]}
              title="工作表颜色"
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => store.setSheetColor(sheet.id, event.target.value)}
            />
            <span className="tab-name">{sheet.name}</span>
            {model.workbook.sheets.length > 1 ? (
              <button
                type="button"
                className="tab-close"
                title="删除工作表"
                onClick={(event) => {
                  event.stopPropagation()
                  if (window.confirm(`删除工作表“${sheet.name}”？该操作不可撤销。`)) {
                    store.removeSheet(sheet.id)
                  }
                }}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
        )
      })}
      <button type="button" className="tab-add" title="新建工作表" onClick={() => store.addSheet()}>
        <Plus size={15} />
      </button>
    </div>
  )
}
