import type { GridRenderer } from '../render/renderer'
import { getModel, isClipboardFallbackActive, useEditorStore } from '../store/editorStore'
import { MAX_COLS, MAX_ROWS, cellLabel, clamp, normRange, rangeLabel, singleCellRange } from '../core/types'
import type { Pos, Range } from '../core/types'

type DragState =
  | { kind: 'select'; pointerId: number }
  | {
      kind: 'pan'
      pointerId: number
      lastX: number
      lastY: number
      startX: number
      startY: number
      moved: boolean
      longPress: boolean
      velocityX: number
      velocityY: number
      lastT: number
      cell: Pos
    }
  | { kind: 'fill'; pointerId: number; source: Range; preview: Range | null }
  | { kind: 'paint'; pointerId: number; anchor: Pos }
  | { kind: 'formulaPoint'; pointerId: number; anchor: Pos }
  | { kind: 'colSelect'; pointerId: number; anchor: number }
  | { kind: 'rowSelect'; pointerId: number; anchor: number }
  | {
      kind: 'colResize'
      pointerId: number
      col: number
      /** 同时调整的列：多选整列时包含全部选中列 */
      cols: number[]
      startX: number
      initialSize: number
      size: number
    }
  | {
      kind: 'rowResize'
      pointerId: number
      row: number
      /** 同时调整的行：多选整行时包含全部选中行 */
      rows: number[]
      startY: number
      initialSize: number
      size: number
    }
  | { kind: 'hScroll'; pointerId: number; grab: number }
  | { kind: 'vScroll'; pointerId: number; grab: number }

/** 多选整行 / 整列后拖动尺寸时，最多同时调整的数量（避免 Ctrl+A 后误改上万行） */
const MULTI_RESIZE_LIMIT = 5000
/** 触摸移动超过该距离才算拖动，避免轻点时的抖动触发滚动 */
const TOUCH_SLOP = 8
/** 长按弹出菜单的时长 */
const LONG_PRESS_MS = 450
/** 双击进入编辑的最大间隔 */
const DOUBLE_TAP_MS = 320
/** 触摸命中填充柄的半径（比鼠标宽，方便手指操作） */
const TOUCH_FILL_RADIUS = 16
/** 惯性滚动每帧（16.7ms）的速度衰减 */
const MOMENTUM_FRICTION = 0.94

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable ||
    target.closest('[data-editor-overlay]') !== null
  )
}

export class EditorInteractions {
  private canvas: HTMLCanvasElement
  private renderer: GridRenderer
  private drag: DragState | null = null
  private detachFns: Array<() => void> = []
  private pointer: { x: number; y: number } | null = null
  private autoScrollRaf = 0
  private autoScrollLast = 0
  /** 当前按下的触摸点（用于双指捏合） */
  private touchPoints = new Map<number, { x: number; y: number }>()
  private pinch: { startDist: number; startZoom: number } | null = null
  private longPressTimer = 0
  private lastTap: { t: number; r: number; c: number } | null = null
  private momentumRaf = 0
  private momentumVX = 0
  private momentumVY = 0
  /** 触屏手势结束后短暂屏蔽 click，避免长按弹出的菜单被抬手时的幽灵点击误触 */
  private suppressClickUntil = 0

  constructor(canvas: HTMLCanvasElement, renderer: GridRenderer) {
    this.canvas = canvas
    this.renderer = renderer
  }

  attach(): () => void {
    const onPointerDown = (e: PointerEvent) => this.handlePointerDown(e)
    const onPointerMove = (e: PointerEvent) => this.handlePointerMove(e)
    const onPointerUp = (e: PointerEvent) => this.handlePointerUp(e)
    const onDblClick = (e: MouseEvent) => this.handleDoubleClick(e)
    const onWheel = (e: WheelEvent) => this.handleWheel(e)
    const onContext = (e: MouseEvent) => this.handleContextMenu(e)
    const onKeyDown = (e: KeyboardEvent) => {
      if (this.renderer.altDown !== e.altKey) {
        this.renderer.altDown = e.altKey
        this.renderer.requestDraw()
      }
      this.handleKeyDown(e)
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (this.renderer.altDown !== e.altKey) {
        this.renderer.altDown = e.altKey
        this.renderer.requestDraw()
      }
    }
    const onCopy = (e: ClipboardEvent) => {
      if (isClipboardFallbackActive()) return
      if (isEditableTarget(e.target)) return
      e.preventDefault()
      useEditorStore.getState().copySelection(false)
    }
    const onCut = (e: ClipboardEvent) => {
      if (isClipboardFallbackActive()) return
      if (isEditableTarget(e.target)) return
      e.preventDefault()
      useEditorStore.getState().copySelection(true)
    }
    const onPaste = (e: ClipboardEvent) => {
      if (isEditableTarget(e.target)) return
      const text = e.clipboardData?.getData('text/plain') ?? ''
      if (!text) return
      e.preventDefault()
      useEditorStore.getState().pasteFromText(text)
    }
    const onBlur = () => {
      this.drag = null
      this.pointer = null
      this.pinch = null
      this.touchPoints.clear()
      this.clearLongPress()
      this.stopAutoScroll()
      this.stopMomentum()
      if (this.renderer.altDown) {
        this.renderer.altDown = false
        this.renderer.requestDraw()
      }
    }
    const onPointerLeave = () => {
      this.canvas.style.cursor = 'default'
      if (!this.renderer.hoverCell) return
      this.renderer.hoverCell = null
      if (this.renderer.altDown) this.renderer.requestDraw()
    }
    const onClickCapture = (e: MouseEvent) => {
      if (performance.now() < this.suppressClickUntil) {
        e.preventDefault()
        e.stopPropagation()
      }
    }

    this.canvas.addEventListener('pointerdown', onPointerDown)
    this.canvas.addEventListener('pointermove', onPointerMove)
    this.canvas.addEventListener('pointerup', onPointerUp)
    this.canvas.addEventListener('pointercancel', onPointerUp)
    this.canvas.addEventListener('dblclick', onDblClick)
    this.canvas.addEventListener('wheel', onWheel, { passive: false })
    this.canvas.addEventListener('contextmenu', onContext)
    this.canvas.addEventListener('blur', onBlur)
    this.canvas.addEventListener('pointerleave', onPointerLeave)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('copy', onCopy)
    window.addEventListener('cut', onCut)
    window.addEventListener('paste', onPaste)
    window.addEventListener('click', onClickCapture, true)

    this.detachFns = [
      () => this.canvas.removeEventListener('pointerdown', onPointerDown),
      () => this.canvas.removeEventListener('pointermove', onPointerMove),
      () => this.canvas.removeEventListener('pointerup', onPointerUp),
      () => this.canvas.removeEventListener('pointercancel', onPointerUp),
      () => this.canvas.removeEventListener('dblclick', onDblClick),
      () => this.canvas.removeEventListener('wheel', onWheel),
      () => this.canvas.removeEventListener('contextmenu', onContext),
      () => this.canvas.removeEventListener('blur', onBlur),
      () => this.canvas.removeEventListener('pointerleave', onPointerLeave),
      () => window.removeEventListener('keydown', onKeyDown),
      () => window.removeEventListener('keyup', onKeyUp),
      () => window.removeEventListener('copy', onCopy),
      () => window.removeEventListener('cut', onCut),
      () => window.removeEventListener('paste', onPaste),
      () => window.removeEventListener('click', onClickCapture, true),
    ]
    return () => this.detach()
  }

  detach(): void {
    for (const fn of this.detachFns) fn()
    this.detachFns = []
    this.drag = null
    this.pointer = null
    this.pinch = null
    this.touchPoints.clear()
    this.lastTap = null
    this.clearLongPress()
    this.stopAutoScroll()
    this.stopMomentum()
  }

  private local(e: MouseEvent | PointerEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return
    const store = useEditorStore.getState()
    const model = getModel()
    const { x, y } = this.local(e)

    if (e.pointerType === 'touch') {
      this.touchPoints.set(e.pointerId, { x, y })
      if (this.touchPoints.size >= 2) {
        this.startPinch(e)
        return
      }
      this.stopMomentum()
    }
    store.closeContextMenu()

    // 编辑公式时，点击/拖选单元格插入引用，而不是提交编辑
    const editingFormula = Boolean(store.edit && store.edit.value.trimStart().startsWith('='))
    if (editingFormula) {
      const hit = this.renderer.hitTest(x, y)
      if (hit.kind === 'body') {
        const pos = model.normalizePos(hit.r, hit.c)
        this.drag = { kind: 'formulaPoint', pointerId: e.pointerId, anchor: pos }
        this.renderer.pointRange = singleCellRange(pos.r, pos.c)
        store.setEditPointing(true)
        this.canvas.setPointerCapture(e.pointerId)
        this.renderer.requestDraw()
        e.preventDefault()
        return
      }
    }

    this.canvas.focus()

    if (store.edit) store.commitEdit('none')
    if (store.formatPainter) {
      const paintHit = this.renderer.hitTest(x, y)
      if (paintHit.kind === 'body') {
        const pos = model.normalizePos(paintHit.r, paintHit.c)
        model.setSelection(pos.r, pos.c)
        this.drag = { kind: 'paint', pointerId: e.pointerId, anchor: pos }
        this.canvas.setPointerCapture(e.pointerId)
        e.preventDefault()
        return
      }
    }

    const resizeCol = this.renderer.colResizeAt(x, y)
    if (resizeCol !== null) {
      const size = model.sheet.colAxis.size(resizeCol)
      this.drag = {
        kind: 'colResize',
        pointerId: e.pointerId,
        col: resizeCol,
        cols: this.resizeColTargets(resizeCol),
        startX: x,
        initialSize: size,
        size,
      }
      this.canvas.setPointerCapture(e.pointerId)
      e.preventDefault()
      return
    }
    const resizeRow = this.renderer.rowResizeAt(x, y)
    if (resizeRow !== null) {
      const size = model.sheet.rowAxis.size(resizeRow)
      this.drag = {
        kind: 'rowResize',
        pointerId: e.pointerId,
        row: resizeRow,
        rows: this.resizeRowTargets(resizeRow),
        startY: y,
        initialSize: size,
        size,
      }
      this.canvas.setPointerCapture(e.pointerId)
      e.preventDefault()
      return
    }

    if (
      this.renderer.fillHandleAt(x, y, e.pointerType === 'touch' ? TOUCH_FILL_RADIUS : 6) &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      this.drag = {
        kind: 'fill',
        pointerId: e.pointerId,
        source: model.primaryRange,
        preview: null,
      }
      this.canvas.setPointerCapture(e.pointerId)
      e.preventDefault()
      return
    }

    const hit = this.renderer.hitTest(x, y)
    const filterCol = this.renderer.filterButtonAt(x, y)
    if (filterCol !== null) {
      store.openFilterMenu(filterCol, e.clientX, e.clientY)
      e.preventDefault()
      e.stopPropagation()
      return
    }
    switch (hit.kind) {
      case 'corner':
        model.selectAll()
        break
      case 'colHeader': {
        if (e.shiftKey) {
          const anchor = model.selection.active.c
          model.selectCols(Math.min(anchor, hit.c), Math.max(anchor, hit.c))
        } else if (e.ctrlKey || e.metaKey) {
          model.selectRange({ r1: 0, c1: hit.c, r2: MAX_ROWS - 1, c2: hit.c }, { add: true })
        } else {
          model.selectCols(hit.c, hit.c)
          this.drag = { kind: 'colSelect', pointerId: e.pointerId, anchor: hit.c }
          this.canvas.setPointerCapture(e.pointerId)
        }
        break
      }
      case 'rowHeader': {
        if (e.shiftKey) {
          const anchor = model.selection.active.r
          model.selectRows(Math.min(anchor, hit.r), Math.max(anchor, hit.r))
        } else if (e.ctrlKey || e.metaKey) {
          model.selectRange({ r1: hit.r, c1: 0, r2: hit.r, c2: MAX_COLS - 1 }, { add: true })
        } else {
          model.selectRows(hit.r, hit.r)
          this.drag = { kind: 'rowSelect', pointerId: e.pointerId, anchor: hit.r }
          this.canvas.setPointerCapture(e.pointerId)
        }
        break
      }
      case 'hScrollbar': {
        const metrics = this.renderer.hScrollbarMetrics()
        const grab = metrics ? clamp(x - metrics.thumb, 0, metrics.thumbSize) : 0
        this.drag = { kind: 'hScroll', pointerId: e.pointerId, grab }
        this.canvas.setPointerCapture(e.pointerId)
        this.renderer.scrollFromHScrollbar(x, grab)
        break
      }
      case 'vScrollbar': {
        const metrics = this.renderer.vScrollbarMetrics()
        const grab = metrics ? clamp(y - metrics.thumb, 0, metrics.thumbSize) : 0
        this.drag = { kind: 'vScroll', pointerId: e.pointerId, grab }
        this.canvas.setPointerCapture(e.pointerId)
        this.renderer.scrollFromVScrollbar(y, grab)
        break
      }
      case 'body': {
        const pos = model.normalizePos(hit.r, hit.c)
        if (e.altKey && store.navigateLink(pos.r, pos.c)) {
          e.preventDefault()
          break
        }
        if (e.pointerType === 'touch') {
          // 触屏：单指拖动平移（带惯性），轻点选中，双击编辑，长按弹菜单（继续拖动则框选）。
          // 单选延后到松手 / 长按，保证滑动浏览时不会误改当前选区。
          if (e.shiftKey) model.setSelection(pos.r, pos.c, { extend: true })
          else if (e.ctrlKey || e.metaKey) model.setSelection(pos.r, pos.c, { add: true })
          this.drag = {
            kind: 'pan',
            pointerId: e.pointerId,
            lastX: x,
            lastY: y,
            startX: x,
            startY: y,
            moved: false,
            longPress: false,
            velocityX: 0,
            velocityY: 0,
            lastT: performance.now(),
            cell: pos,
          }
          this.canvas.setPointerCapture(e.pointerId)
          const clientX = e.clientX
          const clientY = e.clientY
          this.longPressTimer = window.setTimeout(() => {
            this.fireLongPress(e.pointerId, clientX, clientY)
          }, LONG_PRESS_MS)
          e.preventDefault()
          break
        }
        if (e.shiftKey) {
          model.setSelection(pos.r, pos.c, { extend: true })
        } else if (e.ctrlKey || e.metaKey) {
          model.setSelection(pos.r, pos.c, { add: true })
        } else {
          model.setSelection(pos.r, pos.c)
        }
        this.drag = { kind: 'select', pointerId: e.pointerId }
        this.canvas.setPointerCapture(e.pointerId)
        break
      }
      default:
        break
    }
    this.renderer.requestDraw()
  }

  private handlePointerMove(e: PointerEvent): void {
    const { x, y } = this.local(e)
    const store = useEditorStore.getState()
    const model = getModel()

    if (e.pointerType === 'touch') {
      if (this.touchPoints.has(e.pointerId)) this.touchPoints.set(e.pointerId, { x, y })
      if (this.pinch) {
        this.updatePinch()
        e.preventDefault()
        return
      }
      if (this.drag?.kind === 'pan' && this.drag.pointerId === e.pointerId) {
        this.updatePanDrag(e, x, y)
        return
      }
    }

    if (this.renderer.altDown !== e.altKey) {
      this.renderer.altDown = e.altKey
      this.renderer.requestDraw()
    }

    if (!this.drag) {
      // 触屏没有悬停状态，直接忽略（避免手指抬起后残留 hover 绘制）
      if (e.pointerType === 'touch') return
      if (store.formatPainter) {
        const hit = this.renderer.hitTest(x, y)
        this.canvas.style.cursor = hit.kind === 'body' ? 'copy' : 'default'
        this.renderer.hoverResize = null
        this.renderer.requestDraw()
        return
      }
      const resizeCol = this.renderer.colResizeAt(x, y)
      const resizeRow = resizeCol === null ? this.renderer.rowResizeAt(x, y) : null
      const prevHover = this.renderer.hoverResize
      if (resizeCol !== null) {
        this.canvas.style.cursor = 'col-resize'
        this.renderer.hoverResize = { axis: 'col', index: resizeCol }
      } else if (resizeRow !== null) {
        this.canvas.style.cursor = 'row-resize'
        this.renderer.hoverResize = { axis: 'row', index: resizeRow }
      } else {
        const hit = this.renderer.hitTest(x, y)
        this.renderer.hoverResize = null
        if (hit.kind === 'body') {
          const prevCell = this.renderer.hoverCell
          this.renderer.hoverCell = { r: hit.r, c: hit.c }
          if (
            this.renderer.altDown &&
            (!prevCell || prevCell.r !== hit.r || prevCell.c !== hit.c)
          ) {
            this.renderer.requestDraw()
          }
          const linked = e.altKey && model.hasLinkAt(model.activeSheetId, hit.r, hit.c)
          this.canvas.style.cursor = linked
            ? 'pointer'
            : this.renderer.fillHandleAt(x, y)
              ? 'crosshair'
              : 'cell'
        } else {
          const hadCell = this.renderer.hoverCell !== null
          this.renderer.hoverCell = null
          if (hadCell && this.renderer.altDown) this.renderer.requestDraw()
          this.canvas.style.cursor = hit.kind === 'colHeader' || hit.kind === 'rowHeader' ? 'default' : 'default'
        }
      }
      if (prevHover !== this.renderer.hoverResize) this.renderer.requestDraw()
      return
    }

    this.pointer = { x, y }
    this.updateDrag(x, y)
    this.syncAutoScroll()
  }

  private updateDrag(x: number, y: number, scale = 1): void {
    const drag = this.drag
    if (!drag) return
    const model = getModel()
    switch (drag.kind) {
      case 'select': {
        this.autoScroll(x, y, scale)
        const r = this.renderer.rowAt(y)
        const c = this.renderer.colAt(x)
        if (r !== null && c !== null) {
          model.setSelection(r, c, { extend: true })
        }
        break
      }
      case 'formulaPoint': {
        this.autoScroll(x, y, scale)
        const r = this.renderer.rowAt(y)
        const c = this.renderer.colAt(x)
        if (r !== null && c !== null) {
          const pos = model.normalizePos(r, c)
          this.renderer.pointRange = normRange(
            drag.anchor.r,
            drag.anchor.c,
            pos.r,
            pos.c,
          )
          this.renderer.requestDraw()
        }
        break
      }
      case 'fill': {
        this.autoScroll(x, y, scale)
        const r = this.renderer.rowAt(y) ?? 0
        const c = this.renderer.colAt(x) ?? 0
        const preview = this.fillTarget(drag.source, r, c)
        drag.preview = preview
        this.renderer.fillPreview = preview
        this.renderer.requestDraw()
        break
      }
      case 'paint': {
        this.autoScroll(x, y, scale)
        const r = this.renderer.rowAt(y)
        const c = this.renderer.colAt(x)
        if (r !== null && c !== null) {
          model.setSelection(r, c, { extend: true })
        }
        break
      }
      case 'colSelect': {
        if (x < 52 + 24) this.renderer.scrollBy(-24 * scale, 0)
        else if (x > this.renderer.width - 24) this.renderer.scrollBy(24 * scale, 0)
        const c = this.renderer.colAt(Math.max(52, Math.min(x, this.renderer.width - 2)))
        if (c !== null) {
          model.selectCols(
            Math.min(drag.anchor, c),
            Math.max(drag.anchor, c),
          )
        }
        break
      }
      case 'rowSelect': {
        if (y < 30 + 24) this.renderer.scrollBy(0, -24 * scale)
        else if (y > this.renderer.height - 24) this.renderer.scrollBy(0, 24 * scale)
        const r = this.renderer.rowAt(Math.max(30, Math.min(y, this.renderer.height - 2)))
        if (r !== null) {
          model.selectRows(
            Math.min(drag.anchor, r),
            Math.max(drag.anchor, r),
          )
        }
        break
      }
      case 'colResize': {
        const delta = (x - drag.startX) / this.renderer.zoom
        const size = clamp(Math.round(drag.initialSize + delta), 24, 2000)
        drag.size = size
        const count = drag.cols.length
        this.renderer.resizeGuide = {
          axis: 'col',
          index: drag.col,
          pos: this.renderer.colX(drag.col) + size * this.renderer.zoom,
          label: count > 1 ? `${count} 列 · ${size} px` : `${size} px`,
        }
        this.renderer.requestDraw()
        break
      }
      case 'rowResize': {
        const delta = (y - drag.startY) / this.renderer.zoom
        const size = clamp(Math.round(drag.initialSize + delta), 18, 1000)
        drag.size = size
        const count = drag.rows.length
        this.renderer.resizeGuide = {
          axis: 'row',
          index: drag.row,
          pos: this.renderer.rowY(drag.row) + size * this.renderer.zoom,
          label: count > 1 ? `${count} 行 · ${size} px` : `${size} px`,
        }
        this.renderer.requestDraw()
        break
      }
      case 'hScroll':
        this.renderer.scrollFromHScrollbar(x, drag.grab)
        break
      case 'vScroll':
        this.renderer.scrollFromVScrollbar(y, drag.grab)
        break
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      this.touchPoints.delete(e.pointerId)
      if (this.pinch) {
        if (this.touchPoints.size < 2) {
          this.pinch = null
          if (this.touchPoints.size === 0) this.suppressClickUntil = performance.now() + 400
        }
        try {
          this.canvas.releasePointerCapture(e.pointerId)
        } catch {
          // ignore
        }
        return
      }
    }
    this.clearLongPress()
    const drag = this.drag
    this.drag = null
    this.pointer = null
    this.stopAutoScroll()
    if (!drag) return
    const store = useEditorStore.getState()
    try {
      this.canvas.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }
    if (drag.kind === 'pan') {
      if (e.type !== 'pointercancel') {
        if (drag.longPress) this.suppressClickUntil = performance.now() + 400
        if (drag.moved) {
          this.startMomentum(drag.velocityX, drag.velocityY)
        } else if (!drag.longPress) {
          const model = getModel()
          model.setSelection(drag.cell.r, drag.cell.c)
          const now = performance.now()
          const tap = this.lastTap
          if (
            tap &&
            now - tap.t <= DOUBLE_TAP_MS &&
            tap.r === drag.cell.r &&
            tap.c === drag.cell.c
          ) {
            this.lastTap = null
            store.startEdit(drag.cell.r, drag.cell.c)
          } else {
            this.lastTap = { t: now, r: drag.cell.r, c: drag.cell.c }
          }
        }
      }
      this.renderer.requestDraw()
      return
    }
    if (drag.kind === 'fill') {
      this.renderer.fillPreview = null
      const preview = drag.preview
      if (preview && (preview.r1 <= preview.r2 && preview.c1 <= preview.c2)) {
        store.autoFill(preview)
      }
      this.renderer.requestDraw()
    } else if (drag.kind === 'paint') {
      store.applyFormatPainterRange(getModel().primaryRange)
      this.renderer.requestDraw()
    } else if (drag.kind === 'colResize') {
      this.renderer.resizeGuide = null
      store.setColWidths(drag.cols, drag.size)
    } else if (drag.kind === 'rowResize') {
      this.renderer.resizeGuide = null
      store.setRowHeights(drag.rows, drag.size)
    } else if (drag.kind === 'formulaPoint') {
      const range = this.renderer.pointRange
      this.renderer.pointRange = null
      store.setEditPointing(false)
      if (range && e.type !== 'pointercancel') {
        const ref =
          range.r1 === range.r2 && range.c1 === range.c2
            ? cellLabel(range.r1, range.c1)
            : rangeLabel(range)
        store.insertReference(ref)
      }
    } else if (drag.kind === 'select' && e.type !== 'pointercancel' && store.ringLayoutDraft) {
      store.finishRingLayout(getModel().primaryRange)
    }
    this.renderer.requestDraw()
  }

  private clearLongPress(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer)
      this.longPressTimer = 0
    }
  }

  /** 长按：选中单元格（按下时已选中）后弹出右键菜单；之后继续拖动会转为框选 */
  private fireLongPress(pointerId: number, clientX: number, clientY: number): void {
    this.longPressTimer = 0
    const drag = this.drag
    if (!drag || drag.kind !== 'pan' || drag.pointerId !== pointerId || drag.moved) return
    drag.longPress = true
    const model = getModel()
    if (!model.isSelected(drag.cell.r, drag.cell.c)) {
      model.setSelection(drag.cell.r, drag.cell.c)
    }
    this.renderer.requestDraw()
    useEditorStore.getState().openContextMenu(clientX, clientY)
  }

  private startPinch(e: PointerEvent): void {
    this.clearLongPress()
    this.stopAutoScroll()
    this.stopMomentum()
    this.drag = null
    this.pointer = null
    this.lastTap = null
    useEditorStore.getState().closeContextMenu()
    const points = [...this.touchPoints.values()]
    const dist = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
    this.pinch = { startDist: Math.max(1, dist), startZoom: this.renderer.zoom }
    try {
      this.canvas.setPointerCapture(e.pointerId)
    } catch {
      // ignore
    }
    e.preventDefault()
  }

  private updatePinch(): void {
    const pinch = this.pinch
    if (!pinch || this.touchPoints.size < 2) return
    const points = [...this.touchPoints.values()]
    const a = points[0]
    const b = points[1]
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
    const midX = (a.x + b.x) / 2
    const midY = (a.y + b.y) / 2
    const nextZoom = clamp(pinch.startZoom * (dist / pinch.startDist), 0.5, 2)
    useEditorStore.getState().zoomAt(nextZoom, midX, midY)
  }

  private updatePanDrag(e: PointerEvent, x: number, y: number): void {
    const drag = this.drag
    if (!drag || drag.kind !== 'pan' || drag.pointerId !== e.pointerId) return
    const now = performance.now()
    if (drag.longPress) {
      // 长按菜单已弹出：继续拖动说明想框选，关闭菜单并延伸选区
      const dist = Math.hypot(x - drag.startX, y - drag.startY)
      if (dist <= TOUCH_SLOP) return
      useEditorStore.getState().closeContextMenu()
      this.drag = { kind: 'select', pointerId: e.pointerId }
      this.pointer = { x, y }
      this.updateDrag(x, y)
      return
    }
    if (!drag.moved) {
      if (Math.hypot(x - drag.startX, y - drag.startY) < TOUCH_SLOP) {
        drag.lastX = x
        drag.lastY = y
        return
      }
      drag.moved = true
      this.clearLongPress()
      drag.lastX = x
      drag.lastY = y
      drag.lastT = now
      e.preventDefault()
      return
    }
    const dx = x - drag.lastX
    const dy = y - drag.lastY
    const dt = Math.max(1, now - drag.lastT)
    drag.velocityX = drag.velocityX * 0.6 + (dx / dt) * 0.4
    drag.velocityY = drag.velocityY * 0.6 + (dy / dt) * 0.4
    drag.lastX = x
    drag.lastY = y
    drag.lastT = now
    if (dx || dy) this.renderer.scrollBy(-dx, -dy)
    e.preventDefault()
  }

  private startMomentum(vx: number, vy: number): void {
    if (Math.hypot(vx, vy) < 0.08) return
    this.stopMomentum()
    this.momentumVX = vx
    this.momentumVY = vy
    let last = 0
    const tick = (now: number) => {
      this.momentumRaf = 0
      if (this.drag || this.pinch || this.touchPoints.size > 0) return
      const dt = last ? clamp(now - last, 1, 50) : 16.67
      last = now
      this.renderer.scrollBy(-this.momentumVX * dt, -this.momentumVY * dt)
      const decay = Math.pow(MOMENTUM_FRICTION, dt / 16.67)
      this.momentumVX *= decay
      this.momentumVY *= decay
      if (Math.hypot(this.momentumVX, this.momentumVY) < 0.02) {
        this.momentumVX = 0
        this.momentumVY = 0
        return
      }
      this.momentumRaf = requestAnimationFrame(tick)
    }
    this.momentumRaf = requestAnimationFrame(tick)
  }

  private stopMomentum(): void {
    if (this.momentumRaf) {
      cancelAnimationFrame(this.momentumRaf)
      this.momentumRaf = 0
    }
    this.momentumVX = 0
    this.momentumVY = 0
  }

  private fillTarget(source: Range, r: number, c: number): Range | null {
    const downDist = r > source.r2 ? r - source.r2 : 0
    const upDist = r < source.r1 ? source.r1 - r : 0
    const rightDist = c > source.c2 ? c - source.c2 : 0
    const leftDist = c < source.c1 ? source.c1 - c : 0
    const vertical = downDist + upDist
    const horizontal = rightDist + leftDist
    if (vertical === 0 && horizontal === 0) return null
    if (vertical >= horizontal) {
      if (downDist > 0) return { r1: source.r2 + 1, c1: source.c1, r2: r, c2: source.c2 }
      return { r1: r, c1: source.c1, r2: source.r1 - 1, c2: source.c2 }
    }
    if (rightDist > 0) return { r1: source.r1, c1: source.c2 + 1, r2: source.r2, c2: c }
    return { r1: source.r1, c1: c, r2: source.r2, c2: source.c1 - 1 }
  }

  private autoScrollDelta(x: number, y: number): { dx: number; dy: number } {
    const edge = 26
    let dx = 0
    let dy = 0
    if (x < 52 + edge) dx = -24
    else if (x > this.renderer.width - edge) dx = 24
    if (y < 30 + edge) dy = -24
    else if (y > this.renderer.height - edge) dy = 24
    return { dx, dy }
  }

  private autoScroll(x: number, y: number, scale = 1): void {
    const { dx, dy } = this.autoScrollDelta(x, y)
    if (dx || dy) this.renderer.scrollBy(dx * scale, dy * scale)
  }

  /** 指针停在滚动边缘时是否应持续自动滚动 */
  private inAutoScrollEdge(x: number, y: number): boolean {
    const drag = this.drag
    if (!drag) return false
    switch (drag.kind) {
      case 'select':
      case 'formulaPoint':
      case 'fill':
      case 'paint': {
        const { dx, dy } = this.autoScrollDelta(x, y)
        return dx !== 0 || dy !== 0
      }
      case 'colSelect':
        return x < 52 + 24 || x > this.renderer.width - 24
      case 'rowSelect':
        return y < 30 + 24 || y > this.renderer.height - 24
      default:
        return false
    }
  }

  /** 拖拽期间每帧驱动一次，保证鼠标停在边缘不动时也能持续滚动 */
  private syncAutoScroll(): void {
    if (!this.drag || !this.pointer || !this.inAutoScrollEdge(this.pointer.x, this.pointer.y)) {
      this.stopAutoScroll()
      return
    }
    if (this.autoScrollRaf) return
    this.autoScrollLast = 0
    const tick = (now: number) => {
      this.autoScrollRaf = 0
      const pointer = this.pointer
      if (!this.drag || !pointer || !this.inAutoScrollEdge(pointer.x, pointer.y)) return
      const dt = this.autoScrollLast ? clamp(now - this.autoScrollLast, 1, 50) : 16.67
      this.autoScrollLast = now
      this.updateDrag(pointer.x, pointer.y, dt / 16.67)
      if (this.drag && this.inAutoScrollEdge(pointer.x, pointer.y)) {
        this.autoScrollRaf = requestAnimationFrame(tick)
      }
    }
    this.autoScrollRaf = requestAnimationFrame(tick)
  }

  private stopAutoScroll(): void {
    if (this.autoScrollRaf) {
      cancelAnimationFrame(this.autoScrollRaf)
      this.autoScrollRaf = 0
    }
    this.autoScrollLast = 0
  }

  /** 多选整列后拖动列宽：所有选中的整列一起调整；否则只调整当前列 */
  private resizeColTargets(col: number): number[] {
    const cols = new Set<number>()
    for (const range of getModel().selection.ranges) {
      if (range.r1 !== 0 || range.r2 !== MAX_ROWS - 1) continue
      for (let c = range.c1; c <= range.c2; c++) cols.add(c)
    }
    if (cols.size > 1 && cols.size <= MULTI_RESIZE_LIMIT && cols.has(col)) return [...cols]
    return [col]
  }

  /** 多选整行后拖动行高：所有选中的整行一起调整；否则只调整当前行 */
  private resizeRowTargets(row: number): number[] {
    const rows = new Set<number>()
    for (const range of getModel().selection.ranges) {
      if (range.c1 !== 0 || range.c2 !== MAX_COLS - 1) continue
      for (let r = range.r1; r <= range.r2; r++) rows.add(r)
    }
    if (rows.size > 1 && rows.size <= MULTI_RESIZE_LIMIT && rows.has(row)) return [...rows]
    return [row]
  }

  /** 当前选区是否包含整行（用于右键保留多行选择） */
  private isRowInSelection(row: number): boolean {
    return getModel().selection.ranges.some(
      (range) => range.c1 === 0 && range.c2 === MAX_COLS - 1 && row >= range.r1 && row <= range.r2,
    )
  }

  /** 当前选区是否包含整列（用于右键保留多列选择） */
  private isColInSelection(col: number): boolean {
    return getModel().selection.ranges.some(
      (range) => range.r1 === 0 && range.r2 === MAX_ROWS - 1 && col >= range.c1 && col <= range.c2,
    )
  }

  private handleDoubleClick(e: MouseEvent): void {
    const { x, y } = this.local(e)
    const store = useEditorStore.getState()
    const col = this.renderer.colResizeAt(x, y)
    if (col !== null) {
      store.autoFitColumn(col)
      return
    }
    const row = this.renderer.rowResizeAt(x, y)
    if (row !== null) {
      store.autoFitRow(row)
      return
    }
    const hit = this.renderer.hitTest(x, y)
    if (hit.kind === 'body') {
      if (useEditorStore.getState().edit) return
      store.startEdit(hit.r, hit.c)
    }
  }

  private handleWheel(e: WheelEvent): void {
    const store = useEditorStore.getState()
    if (store.edit) return
    this.stopMomentum()
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      const delta = e.deltaY > 0 ? -0.1 : 0.1
      store.setZoom(this.renderer.zoom + delta)
      return
    }
    e.preventDefault()
    if (store.contextMenu) store.closeContextMenu()
    const factor = e.deltaMode === 1 ? 22 : e.deltaMode === 2 ? this.renderer.height : 1
    if (e.shiftKey && e.deltaX === 0) {
      this.renderer.scrollBy(e.deltaY * factor, 0)
    } else {
      this.renderer.scrollBy(e.deltaX * factor, e.deltaY * factor)
    }
  }

  private handleContextMenu(e: MouseEvent): void {
    e.preventDefault()
    const { x, y } = this.local(e)
    const hit = this.renderer.hitTest(x, y)
    const model = getModel()
    if (hit.kind === 'body') {
      if (!model.isSelected(hit.r, hit.c)) {
        model.setSelection(hit.r, hit.c)
      }
    } else if (hit.kind === 'rowHeader') {
      if (!this.isRowInSelection(hit.r)) model.selectRows(hit.r, hit.r)
    } else if (hit.kind === 'colHeader') {
      if (!this.isColInSelection(hit.c)) model.selectCols(hit.c, hit.c)
    }
    useEditorStore.getState().openContextMenu(e.clientX, e.clientY)
  }

  private jump(from: Pos, dr: number, dc: number): Pos {
    const sheet = getModel().sheet
    const startFilled = Boolean(sheet.get(from.r, from.c))
    let r = from.r
    let c = from.c
    for (let i = 0; i < 20_000; i++) {
      const nr = r + dr
      const nc = c + dc
      if (nr < 0 || nc < 0 || nr >= MAX_ROWS || nc >= MAX_COLS) break
      const filled = Boolean(sheet.get(nr, nc))
      if (startFilled) {
        if (!filled) break
      } else if (filled) {
        r = nr
        c = nc
        break
      }
      r = nr
      c = nc
    }
    if (sheet.rowAxis.isHidden(r)) {
      r = sheet.rowAxis.nextVisible(r)
    }
    return { r, c }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (isEditableTarget(e.target)) return
    const store = useEditorStore.getState()
    const model = getModel()
    if (!store.ready) return
    const mod = e.ctrlKey || e.metaKey
    const active = model.selection.active

    if (e.key === 'Escape') {
      if (store.contextMenu) store.closeContextMenu()
      else if (store.filterMenu) store.closeFilterMenu()
      else if (store.compare) store.closeCompare()
      else if (store.dup) store.closeDupCheck()
      else if (store.importDialog) store.closeImportDialog()
      else if (store.find.open) store.closeFind()
      else if (store.ringLayoutDraft) store.cancelRingLayout()
      else if (store.formatPainter) store.toggleFormatPainter()
      else if (model.cutRange) {
        model.cutRange = null
        this.renderer.requestDraw()
      }
      e.preventDefault()
      return
    }

    if (store.importDialog) return

    if (e.altKey && e.key === 'ArrowLeft') {
      // Alt+← 专属“返回上一跳”，同时阻止浏览器后退
      e.preventDefault()
      store.navigateLinkBack()
      return
    }

    if (store.find.open && !mod) {
      // 查找框打开时把输入让给对话框
      if (e.key !== 'Escape') return
    }

    const move = (dr: number, dc: number, extend = false) => {
      store.moveActive(dr, dc, extend)
      e.preventDefault()
    }

    switch (e.key) {
      case 'ArrowUp':
        if (mod) {
          const target = this.jump(active, -1, 0)
          model.setSelection(target.r, target.c, { extend: e.shiftKey })
          this.renderer.ensureVisible(target.r, target.c)
        } else move(-1, 0, e.shiftKey)
        return
      case 'ArrowDown':
        if (mod) {
          const target = this.jump(active, 1, 0)
          model.setSelection(target.r, target.c, { extend: e.shiftKey })
          this.renderer.ensureVisible(target.r, target.c)
        } else move(1, 0, e.shiftKey)
        return
      case 'ArrowLeft':
        if (mod) {
          const target = this.jump(active, 0, -1)
          model.setSelection(target.r, target.c, { extend: e.shiftKey })
          this.renderer.ensureVisible(target.r, target.c)
        } else move(0, -1, e.shiftKey)
        return
      case 'ArrowRight':
        if (mod) {
          const target = this.jump(active, 0, 1)
          model.setSelection(target.r, target.c, { extend: e.shiftKey })
          this.renderer.ensureVisible(target.r, target.c)
        } else move(0, 1, e.shiftKey)
        return
      case 'Tab':
        move(0, e.shiftKey ? -1 : 1)
        return
      case 'Enter':
        if (mod) return
        move(e.shiftKey ? -1 : 1, 0)
        return
      case 'Home':
        if (mod) {
          model.setSelection(0, 0, { extend: e.shiftKey })
          this.renderer.scrollToCell(0, 0)
        } else {
          move(0, -active.c, e.shiftKey)
        }
        e.preventDefault()
        return
      case 'End':
        if (mod) {
          const bounds = model.sheet.usedBounds()
          const r = Math.max(0, bounds.maxRow)
          const c = Math.max(0, bounds.maxCol)
          model.setSelection(r, c, { extend: e.shiftKey })
          this.renderer.ensureVisible(r, c)
          e.preventDefault()
        }
        return
      case 'PageDown': {
        const rows = Math.max(1, this.renderer.visibleRows().length - 1)
        move(rows, 0, e.shiftKey)
        return
      }
      case 'PageUp': {
        const rows = Math.max(1, this.renderer.visibleRows().length - 1)
        move(-rows, 0, e.shiftKey)
        return
      }
      case 'F2':
        store.startEdit(active.r, active.c)
        e.preventDefault()
        return
      case 'Delete':
      case 'Backspace':
        store.clearSelection(false)
        e.preventDefault()
        return
      case ' ':
        if (e.shiftKey) {
          model.selectRows(active.r, active.r)
          e.preventDefault()
          return
        }
        if (mod) {
          model.selectCols(active.c, active.c)
          e.preventDefault()
          return
        }
        break
      case 'Escape':
        return
    }

    if (mod) {
      switch (e.key.toLowerCase()) {
        case 'a':
          store.selectAll()
          e.preventDefault()
          return
        case 'c':
          store.copySelection(false)
          e.preventDefault()
          return
        case 'x':
          store.copySelection(true)
          e.preventDefault()
          return
        case 'v':
          // 交给 paste 事件处理，避免拿不到剪贴板权限
          return
        case 'z':
          if (e.shiftKey) store.redo()
          else store.undo()
          e.preventDefault()
          return
        case 'y':
          store.redo()
          e.preventDefault()
          return
        case 'b':
          store.toggleInline('bold')
          e.preventDefault()
          return
        case 'i':
          store.toggleInline('italic')
          e.preventDefault()
          return
        case 'u':
          store.toggleInline('underline')
          e.preventDefault()
          return
        case 'f':
          store.openFind()
          e.preventDefault()
          return
        case 's':
          store.saveNow()
          e.preventDefault()
          return
        case 'd':
          if (e.shiftKey) store.openDupCheck('duplicate')
          else store.fillDown()
          e.preventDefault()
          return
        case 'r':
          store.fillRight()
          e.preventDefault()
          return
        case 'home': {
          model.setSelection(0, 0, { extend: e.shiftKey })
          this.renderer.scrollToCell(0, 0)
          e.preventDefault()
          return
        }
        case '=':
        case '+':
          store.setZoom(this.renderer.zoom + 0.1)
          e.preventDefault()
          return
        case '-':
          store.setZoom(this.renderer.zoom - 0.1)
          e.preventDefault()
          return
        case '0':
          store.setZoom(1)
          e.preventDefault()
          return
      }
    }

    if (!mod && !e.altKey && e.key.length === 1) {
      store.startEdit(active.r, active.c, e.key)
      e.preventDefault()
    }

    if (mod && e.key.startsWith('Arrow')) {
      e.preventDefault()
    }
  }
}

export function rectForCell(renderer: GridRenderer, r: number, c: number) {
  return renderer.cellRect(r, c)
}

export { singleCellRange, normRange }
