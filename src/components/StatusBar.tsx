import { Minus, Plus } from 'lucide-react'
import { cellLabel, rangeLabel } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs !== 0 && (abs < 1e-4 || abs >= 1e12)) return value.toExponential(3)
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 }).format(value)
}

export function StatusBar() {
  useEditorStore((state) => state.rev)
  const activeSheetId = useEditorStore((state) => state.activeSheetId)
  const zoom = useEditorStore((state) => state.zoom)
  const store = useEditorStore.getState()
  const model = getModel()
  const range = model.primaryRange
  const active = model.selection.active
  const cellCount = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
  const stats = cellCount <= 300_000 ? model.selectionStats() : null
  void activeSheetId

  return (
    <div className="statusbar">
      <span className="status-cell">{cellLabel(active.r, active.c)}</span>
      <span className="status-range">
        {range.r1 === range.r2 && range.c1 === range.c2 ? '' : rangeLabel(range)}
      </span>
      <div className="status-stats">
        {stats && stats.numeric > 0 ? (
          <>
            <span className="status-stat">
              求和 <b>{formatNumber(stats.sum)}</b>
            </span>
            <span className="status-stat">
              平均值 <b>{formatNumber(stats.average)}</b>
            </span>
            <span className="status-stat">
              数值个数 <b>{stats.numeric}</b>
            </span>
            {stats.numeric > 1 ? (
              <span className="status-stat">
                最小 <b>{formatNumber(stats.min)}</b> · 最大 <b>{formatNumber(stats.max)}</b>
              </span>
            ) : null}
          </>
        ) : stats && stats.filled > 0 ? (
          <span className="status-stat">
            非空单元格 <b>{stats.filled}</b>
          </span>
        ) : (
          <span className="status-stat">就绪</span>
        )}
      </div>
      <div className="status-right">
        <span className="status-stat" title="公式引擎：HyperFormula · 渲染：Canvas 2D">
          纯前端引擎
        </span>
        <div className="zoom-control">
          <button
            type="button"
            className="zoom-btn"
            title="缩小"
            onClick={() => store.setZoom(Math.max(0.5, zoom - 0.1))}
          >
            <Minus size={12} />
          </button>
          <button
            type="button"
            className="zoom-value"
            title="恢复 100%"
            style={{ border: 'none', background: 'transparent', cursor: 'pointer' }}
            onClick={() => store.setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="zoom-btn"
            title="放大"
            onClick={() => store.setZoom(Math.min(2, zoom + 0.1))}
          >
            <Plus size={12} />
          </button>
        </div>
      </div>
    </div>
  )
}
