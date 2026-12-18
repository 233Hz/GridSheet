import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Filter, Search, X } from 'lucide-react'
import { colLabel } from '../core/types'
import { useEditorStore } from '../store/editorStore'
import { cx } from './ui'

export function FilterMenu() {
  const menu = useEditorStore((state) => state.filterMenu)
  const store = useEditorStore.getState()
  const searchRef = useRef<HTMLInputElement>(null)
  const allRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!menu) return
    // 触屏上不自动聚焦搜索框，避免一打开筛选就弹出软键盘
    if (window.matchMedia?.('(pointer: coarse)').matches) return
    const timer = setTimeout(() => searchRef.current?.focus(), 40)
    return () => clearTimeout(timer)
  }, [menu?.col])

  const selected = new Set(menu?.selected ?? [])
  useEffect(() => {
    if (allRef.current && menu) {
      allRef.current.indeterminate =
        selected.size > 0 && selected.size < menu.values.length
    }
  })

  if (!menu) return null

  const query = menu.search.trim().toLowerCase()
  const matched = menu.values.filter((item) => {
    if (!query) return true
    if (item.value === '') return '(空白)'.includes(query)
    return item.value.toLowerCase().includes(query)
  })
  const visible = matched.slice(0, 600)
  const allSelected = menu.values.length > 0 && selected.size >= menu.values.length

  const toggleValue = (value: string) => {
    const next = new Set(selected)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    store.updateFilterMenu({ selected: [...next] })
  }

  const toggleAll = () => {
    store.setFilterAll()
  }

  const width = Math.max(240, Math.min(300, window.innerWidth - 16))
  const height = Math.min(460, window.innerHeight - 16)
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(menu.y + 8, window.innerHeight - height - 8))

  return createPortal(
    <div className="filter-menu" style={{ left, top, width, maxHeight: height }} role="dialog" aria-label="筛选">
      <div className="filter-menu-head">
        <span className="filter-menu-title">
          <Filter size={13} />
          筛选 · {colLabel(menu.col)}
        </span>
        <button type="button" className="find-close" title="关闭" onClick={() => store.closeFilterMenu()}>
          <X size={14} />
        </button>
      </div>

      <div className="filter-menu-search">
        <Search size={13} />
        <input
          ref={searchRef}
          value={menu.search}
          placeholder="搜索筛选值"
          onChange={(event) => store.updateFilterMenu({ search: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              store.applyFilterMenu()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              store.closeFilterMenu()
            }
          }}
        />
      </div>

      <div className="filter-menu-toolbar">
        <label className="filter-check">
          <input
            ref={allRef}
            type="checkbox"
            checked={allSelected}
            onChange={toggleAll}
          />
          全选
        </label>
        <span className="filter-selected">
          已选 {selected.size} / {menu.values.length}
        </span>
      </div>

      <div className="filter-menu-list">
        {visible.length === 0 ? (
          <div className="filter-empty">没有匹配的筛选值</div>
        ) : (
          visible.map((item) => (
            <label
              key={item.value || '__blank__'}
              className={cx('filter-item', selected.has(item.value) && 'checked')}
            >
              <input
                type="checkbox"
                checked={selected.has(item.value)}
                onChange={() => toggleValue(item.value)}
              />
              <span className="filter-item-label">{item.value === '' ? '(空白)' : item.value}</span>
              <span className="filter-item-count">{item.count}</span>
            </label>
          ))
        )}
        {matched.length > visible.length ? (
          <div className="filter-truncated">
            还有 {matched.length - visible.length} 项，请使用搜索缩小范围
          </div>
        ) : null}
        {menu.truncated ? (
          <div className="filter-truncated">数据中的不同值超过 5000 个，仅统计了前 5000 个</div>
        ) : null}
      </div>

      <div className="filter-menu-actions">
        <button
          type="button"
          className="btn"
          onClick={() => store.clearColumnFilter()}
          title={`清除 ${colLabel(menu.col)} 列的筛选`}
        >
          清除筛选
        </button>
        <div className="filter-actions-right">
          <button type="button" className="btn" onClick={() => store.closeFilterMenu()}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={() => store.applyFilterMenu()}>
            确定
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
