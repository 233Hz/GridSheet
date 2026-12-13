import { useEffect, useRef } from 'react'
import { GridRenderer } from '../render/renderer'
import { EditorInteractions } from '../interaction/interactions'
import { getModel, setRenderer, useEditorStore } from '../store/editorStore'
import { readGridTheme } from '../render/theme'
import { parseFormulaRefs } from '../core/references'
import type { DupAnalysis } from '../core/duplicates'
import { perfLog, perfNow } from '../core/perfLog'
import { CellEditor } from './CellEditor'

export function GridSurface() {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!canvas || !wrap) return
    const model = getModel()
    const renderer = new GridRenderer(canvas, model)
    renderer.setTheme(readGridTheme())
    setRenderer(renderer)

    const resize = () => {
      const rect = wrap.getBoundingClientRect()
      renderer.resize(rect.width, rect.height)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(wrap)

    const interactions = new EditorInteractions(canvas, renderer)
    const detach = interactions.attach()

    let theme = useEditorStore.getState().theme
    let findSource: Array<{ sheetId: string; r: number; c: number }> | null = null
    let findSheetId = ''
    let dupSource: DupAnalysis | null = null
    let lastActiveSheetId = model.activeSheetId
    const unsubscribe = useEditorStore.subscribe((state) => {
      const subStart = perfNow()
      const activeChanged = model.activeSheetId !== lastActiveSheetId
      lastActiveSheetId = model.activeSheetId
      if (state.theme !== theme) {
        theme = state.theme
        renderer.setTheme(readGridTheme())
      }
      renderer.editingCell =
        state.edit && state.edit.source === 'cell'
          ? { r: state.edit.r, c: state.edit.c }
          : null
      const formula = state.edit?.value ?? ''
      renderer.formulaRefs = formula.trimStart().startsWith('=')
        ? parseFormulaRefs(formula)
        : []
      // 结果数组不变时（仅切换 index）不重复过滤几十万条匹配
      const findStart = perfNow()
      const findMatches = state.find.open ? state.find.matches : null
      if (findMatches !== findSource || model.activeSheetId !== findSheetId) {
        findSource = findMatches
        findSheetId = model.activeSheetId
        renderer.findCells =
          findMatches && findMatches.length
            ? findMatches
                .filter((match) => match.sheetId === model.activeSheetId)
                .map((match) => ({ r: match.r, c: match.c }))
            : []
      }
      const findMs = perfNow() - findStart
      const dupStart = perfNow()
      const dupAnalysis =
        state.dup && state.dup.open && state.dup.sheetId === model.activeSheetId
          ? state.dup.analysis
          : null
      // 分析对象不变时（例如只切换选项还没出结果）不重复复制标记数组
      if (dupAnalysis !== dupSource) {
        dupSource = dupAnalysis
        renderer.dupCells = dupAnalysis ? dupAnalysis.marked : []
      }
      renderer.dupUnique = state.dup?.mode === 'unique'
      const dupMs = perfNow() - dupStart
      const diffStart = perfNow()
      renderer.diffCells =
        state.compare && state.compare.open
          ? state.compare.diffs.flatMap((diff) => {
              const cells: Array<{ r: number; c: number }> = []
              const compare = state.compare!
              if (compare.aSheetId === model.activeSheetId) {
                cells.push({ r: compare.a.r1 + diff.r, c: compare.a.c1 + diff.c })
              }
              if (compare.bSheetId === model.activeSheetId) {
                cells.push({ r: compare.b.r1 + diff.r, c: compare.b.c1 + diff.c })
              }
              return cells
            })
          : []
      const diffMs = perfNow() - diffStart
      const linkStart = perfNow()
      renderer.linkRanges = model.workbook.links
        .flatMap((link) => [link.a, link.b])
        .filter((side) => side.sheetId === model.activeSheetId)
        .map((side) => ({ r1: side.r1, c1: side.col, r2: side.r2, c2: side.col }))
      const linkMs = perfNow() - linkStart
      const clampStart = perfNow()
      renderer.clampScroll()
      const clampMs = perfNow() - clampStart
      renderer.requestDraw()
      const totalMs = perfNow() - subStart
      if (activeChanged || totalMs >= 8 || findMs >= 4 || dupMs >= 4 || clampMs >= 4) {
        perfLog('grid subscription', {
          sheet: model.sheet.name,
          activeChanged,
          findMatches: findMatches?.length ?? 0,
          findCells: renderer.findCells.length,
          dupCells: renderer.dupCells.length,
          diffs: renderer.diffCells.length,
          links: renderer.linkRanges.length,
          findMs: Math.round(findMs * 10) / 10,
          dupMs: Math.round(dupMs * 10) / 10,
          diffMs: Math.round(diffMs * 10) / 10,
          linkMs: Math.round(linkMs * 10) / 10,
          clampMs: Math.round(clampMs * 10) / 10,
          totalMs: Math.round(totalMs * 10) / 10,
        })
      }
    })

    requestAnimationFrame(() => canvas.focus())

    return () => {
      unsubscribe()
      detach()
      observer.disconnect()
      setRenderer(null)
    }
  }, [])

  return (
    <div className="grid-wrap">
      <div className="grid-surface" ref={wrapRef}>
        <canvas ref={canvasRef} className="grid-canvas" tabIndex={0} />
        <CellEditor />
      </div>
    </div>
  )
}
