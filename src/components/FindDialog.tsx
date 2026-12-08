import { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Replace, Search, X } from 'lucide-react'
import { cellLabel } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'

export function FindDialog() {
  const find = useEditorStore((state) => state.find)
  const store = useEditorStore.getState()
  const queryRef = useRef<HTMLInputElement>(null)
  const model = getModel()

  useEffect(() => {
    if (!find.open) return
    const timer = setTimeout(() => {
      queryRef.current?.focus()
      queryRef.current?.select()
    }, 30)
    return () => clearTimeout(timer)
  }, [find.open])

  if (!find.open) return null

  const results = find.showAll
    ? find.matches.slice(0, 400).map((match) => {
        const sheet = model.getSheet(match.sheetId)
        return {
          ...match,
          sheetName: sheet?.name ?? '',
          label: cellLabel(match.r, match.c),
          text: sheet ? model.displayText(sheet, match.r, match.c) : '',
        }
      })
    : []

  return (
    <div className="find-dialog" role="dialog" aria-label="查找与替换">
      <div className="find-head">
        <span className="find-title">查找与替换</span>
        <button type="button" className="find-close" title="关闭 (Esc)" onClick={() => store.closeFind()}>
          <X size={15} />
        </button>
      </div>
      <div className="find-row">
        <Search size={14} style={{ color: 'var(--muted)', flexShrink: 0 }} />
        <input
          ref={queryRef}
          className="find-input"
          placeholder="查找当前工作表"
          value={find.query}
          onChange={(event) => store.updateFind({ query: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              store.findNext(event.shiftKey ? -1 : 1)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              store.closeFind()
            }
          }}
        />
        <span className="find-count">
          {find.searching
            ? '查找中…'
            : find.matches.length
              ? `${find.index + 1} / ${find.matches.length}`
              : '无结果'}
        </span>
      </div>
      <div className="find-row">
        <Replace size={14} style={{ color: 'var(--muted)', flexShrink: 0 }} />
        <input
          className="find-input"
          placeholder="替换为（留空即删除）"
          value={find.replace}
          onChange={(event) => store.updateFind({ replace: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              store.replaceCurrent()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              store.closeFind()
            }
          }}
        />
      </div>
      <div className="find-options">
        <label>
          <input
            type="checkbox"
            checked={find.caseSensitive}
            onChange={(event) => store.updateFind({ caseSensitive: event.target.checked })}
          />
          区分大小写
        </label>
        <label>
          <input
            type="checkbox"
            checked={find.wholeCell}
            onChange={(event) => store.updateFind({ wholeCell: event.target.checked })}
          />
          单元格匹配
        </label>
      </div>
      <div className="find-actions">
        <button
          type="button"
          className="btn icon-only"
          title="上一个 (Shift+Enter)"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => store.findNext(-1)}
          disabled={!find.matches.length}
        >
          <ChevronUp size={15} />
        </button>
        <button
          type="button"
          className="btn icon-only"
          title="下一个 (Enter)"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => store.findNext(1)}
          disabled={!find.matches.length}
        >
          <ChevronDown size={15} />
        </button>
        <button
          type="button"
          className={`btn${find.showAll ? ' active' : ''}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => store.toggleFindAll()}
          disabled={!find.query}
        >
          查找全部
        </button>
        <button
          type="button"
          className="btn"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => store.replaceCurrent()}
          disabled={!find.matches.length}
        >
          替换
        </button>
        <button
          type="button"
          className="btn primary"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => store.replaceAll()}
          disabled={!find.matches.length}
        >
          全部替换
        </button>
      </div>

      {find.showAll ? (
        <div className="find-results">
          {find.searching ? (
            <div className="find-empty">查找中…</div>
          ) : results.length === 0 ? (
            <div className="find-empty">没有匹配结果</div>
          ) : (
            <>
              <div className="find-results-head">
                当前工作表 · 共 {find.matches.length} 处
                {find.matches.length > results.length ? `，显示前 ${results.length} 处` : ''}
              </div>
              {results.map((result, index) => (
                <button
                  type="button"
                  key={`${result.sheetId}-${result.r}-${result.c}`}
                  className={`find-result${index === find.index ? ' active' : ''}`}
                  onClick={() => store.gotoFindMatch(index)}
                >
                  <span className="find-result-sheet">{result.sheetName}</span>
                  <span className="find-result-cell">{result.label}</span>
                  <span className="find-result-text">{result.text || '(空)'}</span>
                </button>
              ))}
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
