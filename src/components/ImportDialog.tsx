import { useEffect, useRef } from 'react'
import { FileSpreadsheet, X } from 'lucide-react'
import { useEditorStore } from '../store/editorStore'

export function ImportDialog() {
  const dialog = useEditorStore((state) => state.importDialog)
  const store = useEditorStore.getState()
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!dialog) return
    rootRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        useEditorStore.getState().closeImportDialog()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog])

  if (!dialog) return null

  const allSelected = dialog.selected.length === dialog.items.length
  const total = dialog.items.length
  const isCsv = dialog.kind === 'csv'

  return (
    <div className="import-overlay">
      <div
        ref={rootRef}
        className="import-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={isCsv ? '导入 CSV 文件' : '导入工作表'}
        tabIndex={-1}
      >
        <div className="find-head">
          <span className="find-title">{isCsv ? '导入 CSV 文件' : '导入工作表'}</span>
          <button
            type="button"
            className="find-close"
            title="取消导入 (Esc)"
            onClick={() => store.closeImportDialog()}
          >
            <X size={15} />
          </button>
        </div>

        <div className="import-file">
          <FileSpreadsheet size={14} />
          <span className="import-file-name" title={dialog.title}>
            {dialog.title}
          </span>
          <span className="import-file-meta">
            共 {total} 个{isCsv ? '文件' : '工作表'}
          </span>
        </div>

        <div className="import-modes" role="group" aria-label="导入方式">
          <button
            type="button"
            className={`btn${dialog.append ? '' : ' active'}`}
            aria-pressed={!dialog.append}
            onClick={() => store.setImportAppend(false)}
          >
            替换当前工作簿
          </button>
          <button
            type="button"
            className={`btn${dialog.append ? ' active' : ''}`}
            aria-pressed={dialog.append}
            onClick={() => store.setImportAppend(true)}
          >
            追加工作表
          </button>
        </div>

        <div className="import-toolbar">
          <button
            type="button"
            className="btn"
            onClick={() => store.setAllImportItems(!allSelected)}
          >
            {allSelected ? '取消全选' : '全选'}
          </button>
          <span className="import-count">已选 {dialog.selected.length} / {total}</span>
        </div>

        <div className="import-list">
          {dialog.items.map((item) => (
            <label className="import-item" key={item.key}>
              <input
                type="checkbox"
                checked={dialog.selected.includes(item.key)}
                onChange={() => store.toggleImportItem(item.key)}
              />
              <span className="import-name" title={item.name}>
                {item.name}
              </span>
              <span className="import-meta">
                {item.rows} 行 × {item.cols} 列
              </span>
            </label>
          ))}
        </div>

        <p className="import-hint">
          {dialog.append
            ? '所选内容会追加到当前工作簿，现有数据保留；重名工作表会自动添加后缀，公式中的表名会同步改写。'
            : '当前工作簿将被替换。若公式引用了未导入的工作表，会显示错误值。'}
        </p>

        <div className="import-footer">
          <button type="button" className="btn" onClick={() => store.closeImportDialog()}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!dialog.selected.length}
            onClick={() => store.confirmImport()}
          >
            {dialog.append ? '追加所选工作表' : '导入所选工作表'}
          </button>
        </div>
      </div>
    </div>
  )
}
