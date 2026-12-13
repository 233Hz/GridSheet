import { X } from 'lucide-react'
import { cellLabel, colLabel, rangeLabel } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'
import { cx } from './ui'

const MAX_SHOWN_GROUPS = 120
const MAX_SHOWN_CELLS = 10

export function DupDialog() {
  const dup = useEditorStore((state) => state.dup)
  // 只订阅“结果是否已过期”的布尔值，避免选区变化时反复重排结果列表
  const stale = useEditorStore((state) => {
    const current = state.dup
    if (!current?.analysis || current.checking) return false
    return current.docVersion !== getModel().docVersion
  })
  const store = useEditorStore.getState()
  if (!dup) return null

  const model = getModel()
  const sheet = model.getSheet(dup.sheetId)
  const analysis = dup.analysis
  const rows = dup.range.r2 - dup.range.r1 + 1
  const cols = dup.range.c2 - dup.range.c1 + 1
  const duplicateMode = dup.mode === 'duplicate'
  const groups = analysis ? analysis.groups.slice(0, MAX_SHOWN_GROUPS) : []
  const groupLabel = duplicateMode ? '重复值' : '唯一值'

  return (
    <div
      className="dup-dialog"
      role="dialog"
      aria-label="唯一值与重复值校验"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          store.closeDupCheck()
        }
      }}
    >
      <div className="find-head">
        <span className="find-title">唯一值 / 重复值校验</span>
        <button
          type="button"
          className="find-close"
          title="关闭 (Esc)"
          onClick={() => store.closeDupCheck()}
        >
          <X size={15} />
        </button>
      </div>

      <div className="dup-range">
        <span className="dup-range-label">
          {sheet ? `${sheet.name}!` : ''}
          {rangeLabel(dup.range)}
        </span>
        <span className="dup-range-meta">
          {rows} 行 × {cols} 列{dup.skipFirstRow ? ' · 跳过首行' : ''}
        </span>
      </div>

      <div className="dup-seg" role="group" aria-label="校验模式">
        <button
          type="button"
          className={cx('dup-seg-btn', duplicateMode && 'active')}
          aria-pressed={duplicateMode}
          onClick={() => store.updateDupOptions({ mode: 'duplicate' })}
        >
          重复值
        </button>
        <button
          type="button"
          className={cx('dup-seg-btn', !duplicateMode && 'active')}
          aria-pressed={!duplicateMode}
          onClick={() => store.updateDupOptions({ mode: 'unique' })}
        >
          唯一值
        </button>
      </div>
      <div className="dup-hint">
        按显示文本比较：{duplicateMode ? '出现 2 次及以上' : '只出现 1 次'}的值会被标出，空单元格不参与。
      </div>

      <div className="dup-options">
        <label>
          比较范围
          <select
            className="tb-select"
            value={dup.scope}
            onChange={(event) =>
              store.updateDupOptions({ scope: event.target.value as 'column' | 'all' })
            }
          >
            <option value="column">按列独立</option>
            <option value="all">跨列整体</option>
          </select>
        </label>
      </div>

      <div className="find-options dup-flags">
        <label>
          <input
            type="checkbox"
            checked={dup.trim}
            onChange={(event) => store.updateDupOptions({ trim: event.target.checked })}
          />
          忽略前后空格
        </label>
        <label>
          <input
            type="checkbox"
            checked={dup.caseSensitive}
            onChange={(event) => store.updateDupOptions({ caseSensitive: event.target.checked })}
          />
          区分大小写
        </label>
        <label title="首行作为标题行，不参与校验">
          <input
            type="checkbox"
            checked={dup.skipFirstRow}
            onChange={(event) => store.updateDupOptions({ skipFirstRow: event.target.checked })}
          />
          跳过首行
        </label>
      </div>

      {dup.checking && !analysis ? (
        <div className="dup-status">正在校验…</div>
      ) : !analysis ? (
        <div className="dup-status">没有可校验的数据</div>
      ) : (
        <>
          <div className="dup-stats">
            <span>
              有效值 <b>{analysis.compared}</b>
            </span>
            <span>
              {groupLabel} <b>{analysis.groupCount}</b>
            </span>
            <span>
              标记单元格 <b>{analysis.markedCount}</b>
            </span>
            {dup.checking ? <span className="dup-refreshing">校验中…</span> : null}
          </div>

          {analysis.groupCount === 0 ? (
            <div className="dup-status">
              {duplicateMode ? '未发现重复值' : '没有只出现一次的值'}
            </div>
          ) : (
            <div className={cx('dup-list', dup.checking && 'busy')}>
              {groups.map((group, index) => (
                <div className="dup-group" key={`${group.col}-${group.text}-${index}`}>
                  <button
                    type="button"
                    className="dup-group-head"
                    onClick={() => {
                      const first = group.cells[0]
                      if (first) store.gotoDupCell(first.r, first.c)
                    }}
                  >
                    {dup.scope === 'column' && group.col >= 0 ? (
                      <span className="dup-col">{colLabel(group.col)}</span>
                    ) : null}
                    <span className="dup-value">{group.text || '(空)'}</span>
                    <span className="dup-count">×{group.count}</span>
                  </button>
                  <div className="dup-cells">
                    {group.cells.slice(0, MAX_SHOWN_CELLS).map((cell) => (
                      <button
                        type="button"
                        key={`${cell.r}-${cell.c}`}
                        className="dup-cell"
                        onClick={() => store.gotoDupCell(cell.r, cell.c)}
                      >
                        {cellLabel(cell.r, cell.c)}
                      </button>
                    ))}
                    {group.cells.length > MAX_SHOWN_CELLS ? (
                      <span className="dup-more">+{group.cells.length - MAX_SHOWN_CELLS}</span>
                    ) : null}
                    {group.truncated ? <span className="dup-more">…</span> : null}
                  </div>
                </div>
              ))}
              {analysis.groupCount > groups.length ? (
                <div className="dup-empty">
                  共 {analysis.groupCount} 组，仅展示前 {groups.length} 组
                </div>
              ) : null}
              {analysis.marked.length < analysis.markedCount ? (
                <div className="dup-empty">
                  标记过多，画布只高亮前 {analysis.marked.length} 个单元格
                </div>
              ) : null}
            </div>
          )}
        </>
      )}

      <div className="dup-footer">
        <span className={cx('dup-footnote', stale && 'warn')}>
          {stale ? '数据已修改，结果可能过期' : '重复项用底色、唯一项用虚线框标出'}
        </span>
        <div className="dup-actions">
          <button
            type="button"
            className="btn"
            disabled={dup.checking}
            onClick={() => store.rescanDup()}
          >
            重新校验
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!analysis || !analysis.marked.length}
            onClick={() => store.selectDupCells()}
          >
            选中标记
          </button>
        </div>
      </div>
    </div>
  )
}
