import { CheckCircle2, X, XCircle } from 'lucide-react'
import { rangeLabel } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'

export function CompareDialog() {
  const compare = useEditorStore((state) => state.compare)
  const store = useEditorStore.getState()
  if (!compare) return null
  const model = getModel()
  const sheetA = model.getSheet(compare.aSheetId)
  const sheetB = model.getSheet(compare.bSheetId)
  const crossSheet = compare.aSheetId !== compare.bSheetId
  const rows = compare.a.r2 - compare.a.r1 + 1
  const cols = compare.a.c2 - compare.a.c1 + 1
  const shown = compare.diffs.slice(0, 300)

  return (
    <div className="compare-dialog" role="dialog" aria-label="区域数据对比">
      <div className="find-head">
        <span className="find-title">区域数据对比</span>
        <button type="button" className="find-close" title="关闭" onClick={() => store.closeCompare()}>
          <X size={15} />
        </button>
      </div>

      <div className="compare-ranges">
        <div>
          <span className="compare-tag">区域 A</span>
          {sheetA ? `${sheetA.name}!` : ''}
          {rangeLabel(compare.a)}
        </div>
        <div>
          <span className="compare-tag">区域 B</span>
          {sheetB ? `${sheetB.name}!` : ''}
          {rangeLabel(compare.b)}
        </div>
        <div className="compare-size">
          对比范围：{rows} 行 × {cols} 列
        </div>
      </div>

      {compare.equal ? (
        <div className="compare-status equal">
          <CheckCircle2 size={18} />
          两块区域的 {rows * cols} 个单元格数据完全一致
        </div>
      ) : (
        <>
          <div className="compare-status diff">
            <XCircle size={18} />
            共发现 <b>{compare.diffCount}</b> 处不同
            {compare.diffCount > compare.diffs.length
              ? `（仅展示前 ${compare.diffs.length} 处）`
              : ''}
          </div>
          <div className="compare-list">
            {shown.map((diff) => (
              <div className="compare-row" key={`${diff.aRef}-${diff.bRef}`}>
                <div className="compare-side">
                  <span className="compare-ref">{diff.aRef}</span>
                  <span className="compare-value">{diff.aValue || '(空)'}</span>
                </div>
                <span className="compare-arrow">≠</span>
                <div className="compare-side">
                  <span className="compare-ref">{diff.bRef}</span>
                  <span className="compare-value">{diff.bValue || '(空)'}</span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="compare-footer">
        <span>
          {crossSheet
            ? '差异单元格已标注在各自工作表中，切换工作表即可查看另一侧'
            : '差异单元格已在表格中用深色边框标出'}
        </span>
        <button type="button" className="btn primary" onClick={() => store.closeCompare()}>
          关闭
        </button>
      </div>
    </div>
  )
}
