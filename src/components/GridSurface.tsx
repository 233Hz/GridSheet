import { useEffect, useRef } from 'react'
import { GridRenderer } from '../render/renderer'
import { EditorInteractions } from '../interaction/interactions'
import { getModel, setRenderer, useEditorStore } from '../store/editorStore'
import { readGridTheme } from '../render/theme'
import { parseFormulaRefs } from '../core/references'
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
    const unsubscribe = useEditorStore.subscribe((state) => {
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
      renderer.findCells =
        state.find.open && state.find.matches.length
          ? state.find.matches
              .filter((match) => match.sheetId === model.activeSheetId)
              .map((match) => ({ r: match.r, c: match.c }))
          : []
      renderer.diffCells =
        state.compare && state.compare.open
          ? state.compare.diffs.flatMap((diff) => [
              { r: state.compare!.a.r1 + diff.r, c: state.compare!.a.c1 + diff.c },
              { r: state.compare!.b.r1 + diff.r, c: state.compare!.b.c1 + diff.c },
            ])
          : []
      renderer.linkRanges = model.workbook.links
        .flatMap((link) => [link.a, link.b])
        .filter((side) => side.sheetId === model.activeSheetId)
        .map((side) => ({ r1: side.r1, c1: side.col, r2: side.r2, c2: side.col }))
      renderer.clampScroll()
      renderer.requestDraw()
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
