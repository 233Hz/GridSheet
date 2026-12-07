import { Link2 } from 'lucide-react'
import { colLabel } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'

export function RelationBar() {
  const draft = useEditorStore((state) => state.linkDraft)
  const selection = useEditorStore((state) => state.selection)
  const activeSheetId = useEditorStore((state) => state.activeSheetId)
  useEditorStore((state) => state.rev)
  if (!draft) return null

  const store = useEditorStore.getState()
  const model = getModel()
  const sourceSheet = model.getSheet(draft.sheetId)
  const targetSheet = model.getSheet(activeSheetId)
  const range = selection.ranges[0]
  const targetBounds = targetSheet?.usedBounds()
  const previewR2 =
    range && targetBounds?.rows ? Math.min(range.r2, Math.max(0, targetBounds.maxRow)) : range?.r2
  const targetValid =
    Boolean(targetSheet) &&
    activeSheetId !== draft.sheetId &&
    Boolean(range) &&
    range.c1 === range.c2 &&
    !(range.r1 === 0 && range.r2 === 0 && range.c1 === 0 && range.c2 === 0) &&
    Boolean(targetBounds?.rows)

  return (
    <div className="link-bar" role="status" aria-live="polite">
      <span className="link-bar-badge">
        <Link2 size={11} /> 关联
      </span>
      <span className="link-bar-field">
        源：{sourceSheet?.name ?? '已删除'}!{colLabel(draft.col)}
        {draft.r1 + 1}:{draft.r2 + 1}
      </span>
      <span className="link-bar-arrow">→</span>
      {targetValid && range ? (
        <span className="link-bar-field">
          目标：{targetSheet?.name}!{colLabel(range.c1)}
          {range.r1 + 1}:{(previewR2 ?? range.r2) + 1}
        </span>
      ) : (
        <span className="link-bar-hint">切换到另一张工作表并框选一列</span>
      )}
      <span className="link-bar-hint">Alt+点击跳转</span>
      <button type="button" className="btn" onClick={() => store.cancelLink()}>
        取消
      </button>
      <button
        type="button"
        className="btn primary"
        disabled={!targetValid}
        onClick={() => store.confirmLink()}
      >
        建立关联
      </button>
    </div>
  )
}
