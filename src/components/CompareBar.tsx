import { GitCompare } from 'lucide-react'
import { rangeLabel } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'

export function CompareBar() {
  const draft = useEditorStore((state) => state.compareDraft)
  const selection = useEditorStore((state) => state.selection)
  const activeSheetId = useEditorStore((state) => state.activeSheetId)
  useEditorStore((state) => state.rev)
  if (!draft) return null

  const store = useEditorStore.getState()
  const model = getModel()
  const sourceSheet = model.getSheet(draft.sheetId)
  const targetSheet = model.getSheet(activeSheetId)
  const range = selection.ranges[0]
  const rows = draft.range.r2 - draft.range.r1 + 1
  const cols = draft.range.c2 - draft.range.c1 + 1
  const targetRows = range ? range.r2 - range.r1 + 1 : 0
  const targetCols = range ? range.c2 - range.c1 + 1 : 0
  const valid =
    Boolean(targetSheet) &&
    activeSheetId !== draft.sheetId &&
    Boolean(range) &&
    targetRows === rows &&
    targetCols === cols

  return (
    <div className="link-bar compare-bar" role="status" aria-live="polite">
      <span className="link-bar-badge">
        <GitCompare size={11} /> 对比
      </span>
      <span className="link-bar-field">
        区域 A：{sourceSheet?.name ?? '已删除'}!{rangeLabel(draft.range)}
      </span>
      <span className="link-bar-arrow">→</span>
      {valid && range ? (
        <span className="link-bar-field">
          区域 B：{targetSheet?.name}!{rangeLabel(range)}
        </span>
      ) : (
        <span className="link-bar-hint">
          切换到另一张工作表并框选 {rows}×{cols} 的区域
        </span>
      )}
      <button type="button" className="btn" onClick={() => store.cancelCompare()}>
        取消
      </button>
      <button
        type="button"
        className="btn primary"
        disabled={!valid}
        onClick={() => store.confirmCompare()}
      >
        开始对比
      </button>
    </div>
  )
}
