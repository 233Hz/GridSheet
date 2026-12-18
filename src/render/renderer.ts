import type { BorderSide, BorderStyle, Borders, Cell, CellStyle, Pos, Range } from '../core/types'
import {
  HEADER_HEIGHT,
  HEADER_WIDTH,
  MAX_COLS,
  MAX_ROWS,
  clamp,
  colLabel,
  key,
  keyCol,
} from '../core/types'
import type { EditorModel } from '../core/model'
import { formatNumber } from '../core/format'
import { perfLog, perfLogIfSlow, perfNow } from '../core/perfLog'
import { readGridTheme } from './theme'
import type { GridTheme } from './theme'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface VisibleCol {
  c: number
  x: number
  w: number
}

export interface VisibleRow {
  r: number
  y: number
  h: number
}

export type HitArea =
  | { kind: 'body'; r: number; c: number }
  | { kind: 'colHeader'; c: number }
  | { kind: 'rowHeader'; r: number }
  | { kind: 'corner' }
  | { kind: 'hScrollbar' }
  | { kind: 'vScrollbar' }
  | { kind: 'outside' }

interface ScrollbarMetrics {
  track: number
  trackSize: number
  thumb: number
  thumbSize: number
}

/** 内容末端额外预留的空白，占视口的比例 */
const SCROLL_TAIL_RATIO = 0.5
/** 滚动范围至少容纳的视口数，保证空表 / 少量内容也能平滑滚动 */
const MIN_SCROLL_VIEWPORTS = 2
/** 滚动条滑块最小长度 */
const MIN_SCROLLBAR_THUMB = 28

/** 边框样式 → 线宽（CSS px）与虚线间隔，对应 Excel 的线型 */
const BORDER_STROKES: Record<BorderStyle, { width: number; dash: number[] }> = {
  none: { width: 0, dash: [] },
  hair: { width: 1, dash: [] },
  thin: { width: 1, dash: [] },
  medium: { width: 2, dash: [] },
  thick: { width: 3, dash: [] },
  double: { width: 1, dash: [] },
  dashed: { width: 1, dash: [5, 3] },
  dotted: { width: 1, dash: [1, 2] },
  dashDot: { width: 1, dash: [5, 3, 1, 3] },
  dashDotDot: { width: 1, dash: [5, 3, 1, 3, 1, 3] },
  mediumDashed: { width: 2, dash: [5, 3] },
}

/** 相邻单元格共享同一条边时的优先级：线越粗越优先，实线优先于同宽虚线 */
const BORDER_RANK: Record<BorderStyle, number> = {
  none: 0,
  hair: 1,
  dotted: 2,
  dashDotDot: 2,
  dashDot: 3,
  dashed: 3,
  thin: 4,
  mediumDashed: 5,
  medium: 5,
  thick: 6,
  double: 7,
}

/**
 * Canvas 2D 表格渲染器。
 *
 * 性能要点：
 * - 只绘制视口内单元格（虚拟滚动）
 * - 文本宽度 / 换行结果 / 数字格式均有缓存
 * - 所有坐标换算通过 Axis 二分查找，不生成前缀和数组
 * - 滚动、选区等高频操作直接重绘 canvas，不经过 React
 */
export class GridRenderer {
  readonly canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  model: EditorModel
  theme: GridTheme

  zoom = 1
  scrollX = 0
  scrollY = 0
  width = 0
  height = 0
  dpr = 1

  hoverCell: Pos | null = null
  hoverResize: { axis: 'col' | 'row'; index: number } | null = null
  resizeGuide: { axis: 'col' | 'row'; index: number; pos: number; label: string } | null = null
  fillPreview: Range | null = null
  editingCell: Pos | null = null
  /** 公式编辑时高亮的引用区域 */
  formulaRefs: Range[] = []
  /** 查找匹配项高亮 */
  findCells: Pos[] = []
  /** 唯一值 / 重复值校验命中的单元格 */
  dupCells: Pos[] = []
  /** 校验模式为「唯一值」时用虚线框标注，重复值用底色标注 */
  dupUnique = false
  /** 区域对比中不一致的单元格 */
  diffCells: Pos[] = []
  /** 当前表中已设置关联的字段列 */
  linkRanges: Range[] = []
  /** 编辑公式时框选单元格的预览区域 */
  pointRange: Range | null = null
  /** 是否按住了 Alt（用于把关联单元格置灰） */
  altDown = false

  private raf = 0
  private textWidthCache = new Map<string, number>()
  private wrapCache = new Map<string, string[]>()
  private findSet: Set<number> | null = null
  private findSetSource: Pos[] | null = null
  private dupSet: Set<number> | null = null
  private dupSetSource: Pos[] | null = null
  /** 导航到内容范围之外时临时扩展的滚动上限（如名称框跳转、Ctrl+方向键） */
  private navScrollX = 0
  private navScrollY = 0
  private lastDrawSheetId = ''

  constructor(canvas: HTMLCanvasElement, model: EditorModel) {
    this.canvas = canvas
    this.model = model
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('Canvas 2D 不可用')
    this.ctx = ctx
    this.theme = readGridTheme()
  }

  get sheet() {
    return this.model.sheet
  }

  get fontFamily(): string {
    return this.theme.fontFamily
  }

  setTheme(theme: GridTheme): void {
    this.theme = theme
    this.textWidthCache.clear()
    this.wrapCache.clear()
    this.requestDraw()
  }

  resize(cssWidth: number, cssHeight: number): void {
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    this.width = Math.max(1, Math.floor(cssWidth))
    this.height = Math.max(1, Math.floor(cssHeight))
    this.dpr = dpr
    const pxW = Math.floor(this.width * dpr)
    const pxH = Math.floor(this.height * dpr)
    if (this.canvas.width !== pxW || this.canvas.height !== pxH) {
      this.canvas.width = pxW
      this.canvas.height = pxH
    }
    this.canvas.style.width = this.width + 'px'
    this.canvas.style.height = this.height + 'px'
    this.clampScroll()
    // ResizeObserver 回调在 rAF 之后、浏览器绘制之前执行；重设 canvas 尺寸会清空画布
    // （alpha:false 下呈黑色）。若只调用 requestDraw，重绘要等到下一帧，中间这一帧
    // 就会黑屏，连续拖动窗口大小时每帧都会被打回黑色，因此这里同步重绘。
    if (this.raf) {
      cancelAnimationFrame(this.raf)
      this.raf = 0
    }
    this.draw()
  }

  requestDraw(): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      this.draw()
    })
  }

  // ------------------------------------------------------------------ 几何

  get freezeWidth(): number {
    return this.sheet.colAxis.offset(this.sheet.freezeCols) * this.zoom
  }

  get freezeHeight(): number {
    return this.sheet.rowAxis.offset(this.sheet.freezeRows) * this.zoom
  }

  get maxScrollX(): number {
    return Math.max(this.nominalMaxScrollX(), this.navScrollX)
  }

  get maxScrollY(): number {
    return Math.max(this.nominalMaxScrollY(), this.navScrollY)
  }

  /** 可滚动的横向视口长度（扣除冻结列与滚动条留白） */
  private get scrollViewportX(): number {
    return Math.max(1, this.width - HEADER_WIDTH - 2 - this.freezeWidth)
  }

  private get scrollViewportY(): number {
    return Math.max(1, this.height - HEADER_HEIGHT - 2 - this.freezeHeight)
  }

  /** 横向可滚动内容总长度（含末端留白），由已用区域决定 */
  private scrollContentX(): number {
    const used = this.sheet.usedBounds()
    const end = Math.max(
      0,
      this.sheet.colAxis.offset(used.maxCol + 1) * this.zoom - this.freezeWidth,
    )
    const viewport = this.scrollViewportX
    return Math.max(end + viewport * SCROLL_TAIL_RATIO, viewport * MIN_SCROLL_VIEWPORTS)
  }

  private scrollContentY(): number {
    const used = this.sheet.usedBounds()
    const end = Math.max(
      0,
      this.sheet.rowAxis.offset(used.maxRow + 1) * this.zoom - this.freezeHeight,
    )
    const viewport = this.scrollViewportY
    return Math.max(end + viewport * SCROLL_TAIL_RATIO, viewport * MIN_SCROLL_VIEWPORTS)
  }

  private nominalMaxScrollX(): number {
    return Math.max(0, this.scrollContentX() - this.scrollViewportX)
  }

  private nominalMaxScrollY(): number {
    return Math.max(0, this.scrollContentY() - this.scrollViewportY)
  }

  colWidth(c: number): number {
    return this.sheet.colAxis.size(c) * this.zoom
  }

  rowHeight(r: number): number {
    return this.sheet.rowAxis.size(r) * this.zoom
  }

  colX(c: number): number {
    const fc = this.sheet.freezeCols
    const scroll = c >= fc ? this.scrollX : 0
    return HEADER_WIDTH + this.sheet.colAxis.offset(c) * this.zoom - scroll
  }

  rowY(r: number): number {
    const fr = this.sheet.freezeRows
    const scroll = r >= fr ? this.scrollY : 0
    return HEADER_HEIGHT + this.sheet.rowAxis.offset(r) * this.zoom - scroll
  }

  /** 单元格屏幕矩形（合并区自动扩展） */
  cellRect(r: number, c: number): Rect {
    const merge = this.sheet.getMergeAt(r, c)
    if (!merge) {
      return { x: this.colX(c), y: this.rowY(r), w: this.colWidth(c), h: this.rowHeight(r) }
    }
    return this.mergeRect(merge)
  }

  mergeRect(merge: Range): Rect {
    const x1 = this.colX(merge.c1)
    const y1 = this.rowY(merge.r1)
    const x2 = this.colX(merge.c2) + this.colWidth(merge.c2)
    const y2 = this.rowY(merge.r2) + this.rowHeight(merge.r2)
    return { x: x1, y: y1, w: Math.max(0, x2 - x1), h: Math.max(0, y2 - y1) }
  }

  rangeRect(range: Range): Rect {
    const x1 = this.colX(range.c1)
    const y1 = this.rowY(range.r1)
    const x2 = this.colX(range.c2) + this.colWidth(range.c2)
    const y2 = this.rowY(range.r2) + this.rowHeight(range.r2)
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
  }

  visibleCols(): VisibleCol[] {
    const sheet = this.sheet
    const axis = sheet.colAxis
    const fc = sheet.freezeCols
    const z = this.zoom
    const out: VisibleCol[] = []
    for (let c = 0; c < fc; c++) {
      const size = axis.size(c)
      if (size <= 0) continue
      const x = HEADER_WIDTH + axis.offset(c) * z
      if (x > this.width) break
      out.push({ c, x, w: size * z })
    }
    const frozenEdge = HEADER_WIDTH + axis.offset(fc) * z
    let start = axis.indexAt(axis.offset(fc) + this.scrollX / z)
    if (start < fc) start = fc
    let c = start
    while (c < MAX_COLS) {
      if (axis.size(c) <= 0) {
        const next = axis.nextVisible(c)
        if (next <= c || axis.size(next) <= 0) break
        c = next
      }
      const w = axis.size(c) * z
      const x = HEADER_WIDTH + axis.offset(c) * z - this.scrollX
      if (x > this.width) break
      if (x + w > frozenEdge + 0.5) out.push({ c, x, w })
      c++
    }
    return out
  }

  visibleRows(): VisibleRow[] {
    const sheet = this.sheet
    const axis = sheet.rowAxis
    const fr = sheet.freezeRows
    const z = this.zoom
    const out: VisibleRow[] = []
    for (let r = 0; r < fr; r++) {
      const size = axis.size(r)
      if (size <= 0) continue
      const y = HEADER_HEIGHT + axis.offset(r) * z
      if (y > this.height) break
      out.push({ r, y, h: size * z })
    }
    const frozenEdge = HEADER_HEIGHT + axis.offset(fr) * z
    let start = axis.indexAt(axis.offset(fr) + this.scrollY / z)
    if (start < fr) start = fr
    let r = start
    while (r < MAX_ROWS) {
      if (axis.size(r) <= 0) {
        const next = axis.nextVisible(r)
        if (next <= r || axis.size(next) <= 0) break
        r = next
      }
      const h = axis.size(r) * z
      const y = HEADER_HEIGHT + axis.offset(r) * z - this.scrollY
      if (y > this.height) break
      if (y + h > frozenEdge + 0.5) out.push({ r, y, h })
      r++
    }
    return out
  }

  colAt(x: number): number | null {
    if (x < HEADER_WIDTH || x > this.width) return null
    const sheet = this.sheet
    const fc = sheet.freezeCols
    const fw = this.freezeWidth
    if (x < HEADER_WIDTH + fw && fc > 0) {
      const idx = sheet.colAxis.indexAt((x - HEADER_WIDTH) / this.zoom)
      return clamp(idx, 0, fc - 1)
    }
    const idx = sheet.colAxis.indexAt((x - HEADER_WIDTH + this.scrollX) / this.zoom)
    return Math.max(idx, fc)
  }

  rowAt(y: number): number | null {
    if (y < HEADER_HEIGHT || y > this.height) return null
    const sheet = this.sheet
    const fr = sheet.freezeRows
    const fh = this.freezeHeight
    if (y < HEADER_HEIGHT + fh && fr > 0) {
      const idx = sheet.rowAxis.indexAt((y - HEADER_HEIGHT) / this.zoom)
      return clamp(idx, 0, fr - 1)
    }
    let idx = Math.max(
      sheet.rowAxis.indexAt((y - HEADER_HEIGHT + this.scrollY) / this.zoom),
      fr,
    )
    if (sheet.rowAxis.isHidden(idx)) idx = sheet.rowAxis.nextVisible(idx)
    return sheet.rowAxis.size(idx) > 0 ? idx : null
  }

  /** 根据屏幕坐标返回可交互区域 */
  hitTest(x: number, y: number): HitArea {
    if (x < 0 || y < 0 || x > this.width || y > this.height) return { kind: 'outside' }
    if (x < HEADER_WIDTH && y < HEADER_HEIGHT) return { kind: 'corner' }
    if (y < HEADER_HEIGHT) {
      if (x < HEADER_WIDTH) return { kind: 'corner' }
      const c = this.colAt(x)
      return c === null ? { kind: 'outside' } : { kind: 'colHeader', c }
    }
    if (x < HEADER_WIDTH) {
      const r = this.rowAt(y)
      return r === null ? { kind: 'outside' } : { kind: 'rowHeader', r }
    }
    if (this.hScrollbarMetrics() && y >= this.height - 12) return { kind: 'hScrollbar' }
    if (this.vScrollbarMetrics() && x >= this.width - 12) return { kind: 'vScrollbar' }
    const r = this.rowAt(y)
    const c = this.colAt(x)
    if (r === null || c === null) return { kind: 'outside' }
    return { kind: 'body', r, c }
  }

  colResizeAt(x: number, y: number): number | null {
    if (y > HEADER_HEIGHT || y < 0 || x < HEADER_WIDTH) return null
    const cols = this.visibleCols()
    for (const col of cols) {
      if (Math.abs(x - (col.x + col.w)) <= 4) return col.c
      if (Math.abs(x - col.x) <= 2 && col.c > 0) return col.c - 1
    }
    return null
  }

  rowResizeAt(x: number, y: number): number | null {
    if (x > HEADER_WIDTH || x < 0 || y < HEADER_HEIGHT) return null
    const rows = this.visibleRows()
    for (const row of rows) {
      if (Math.abs(y - (row.y + row.h)) <= 4) return row.r
      if (Math.abs(y - row.y) <= 2 && row.r > 0) return row.r - 1
    }
    return null
  }

  fillHandleAt(x: number, y: number, radius = 6): boolean {
    const sel = this.model.selection
    if (!sel.ranges.length) return false
    const rect = this.rangeRect(sel.ranges[0])
    const hx = rect.x + rect.w
    const hy = rect.y + rect.h
    return Math.abs(x - hx) <= radius && Math.abs(y - hy) <= radius
  }

  // ------------------------------------------------------------------ 滚动

  clampScroll(): void {
    const start = perfNow()
    const nominalX = this.nominalMaxScrollX()
    const nominalY = this.nominalMaxScrollY()
    if (this.scrollX <= nominalX) this.navScrollX = 0
    if (this.scrollY <= nominalY) this.navScrollY = 0
    this.scrollX = clamp(this.scrollX, 0, Math.max(nominalX, this.navScrollX))
    this.scrollY = clamp(this.scrollY, 0, Math.max(nominalY, this.navScrollY))
    perfLogIfSlow('renderer.clampScroll', start, 4, {
      sheet: this.sheet.name,
      maxX: Math.round(nominalX),
      maxY: Math.round(nominalY),
    })
  }

  scrollBy(dx: number, dy: number): void {
    this.scrollX = clamp(this.scrollX + dx, 0, this.maxScrollX)
    this.scrollY = clamp(this.scrollY + dy, 0, this.maxScrollY)
    this.requestDraw()
  }

  setScroll(x: number, y: number): void {
    this.scrollX = clamp(x, 0, this.maxScrollX)
    this.scrollY = clamp(y, 0, this.maxScrollY)
    this.requestDraw()
  }

  ensureVisible(r: number, c: number): void {
    const sheet = this.sheet
    const fc = sheet.freezeCols
    const fr = sheet.freezeRows
    const leftBound = HEADER_WIDTH + this.freezeWidth + 2
    const rightBound = this.width - 2
    const topBound = HEADER_HEIGHT + this.freezeHeight + 2
    const bottomBound = this.height - 2

    if (c >= fc) {
      const x = this.colX(c)
      const w = this.colWidth(c)
      // 单元格比可视区还宽时（如拉得很宽的 B 列）只对齐左边界：
      // 否则“左边界可见”和“右边界可见”会互相覆盖，按上下键就会来回横向跳动
      if (x < leftBound) this.scrollX += x - leftBound
      else if (w > rightBound - leftBound) {
        if (x > rightBound) this.scrollX += x - leftBound
      } else if (x + w > rightBound) this.scrollX += x + w - rightBound
    }
    if (r >= fr) {
      const y = this.rowY(r)
      const h = this.rowHeight(r)
      // 纵向同理：行高超过可视区时只对齐上边界，避免按左右键时纵向跳动
      if (y < topBound) this.scrollY += y - topBound
      else if (h > bottomBound - topBound) {
        if (y > bottomBound) this.scrollY += y - topBound
      } else if (y + h > bottomBound) this.scrollY += y + h - bottomBound
    }
    // 目标单元格可能在已用区域之外，临时扩展滚动范围以保证能滚动到它
    this.navScrollX = Math.max(this.navScrollX, this.scrollX)
    this.navScrollY = Math.max(this.navScrollY, this.scrollY)
    this.clampScroll()
    this.requestDraw()
  }

  scrollToCell(r: number, c: number): void {
    const sheet = this.sheet
    const fc = sheet.freezeCols
    const fr = sheet.freezeRows
    this.scrollX =
      c >= fc ? Math.max(0, (sheet.colAxis.offset(c) - sheet.colAxis.offset(fc)) * this.zoom) : 0
    this.scrollY =
      r >= fr ? Math.max(0, (sheet.rowAxis.offset(r) - sheet.rowAxis.offset(fr)) * this.zoom) : 0
    this.navScrollX = Math.max(this.navScrollX, this.scrollX)
    this.navScrollY = Math.max(this.navScrollY, this.scrollY)
    this.clampScroll()
    this.requestDraw()
  }

  /**
   * 缩放：按比例缩放滚动偏移，保持视口左上角的内容不移动，
   * 避免放大后起始内容跑出视口；冻结区随缩放一起变大。
   */
  setZoom(zoom: number): void {
    const next = clamp(Math.round(zoom * 100) / 100, 0.5, 2)
    if (next === this.zoom) return
    const prev = this.zoom
    this.zoom = next
    if (prev > 0) {
      const ratio = next / prev
      this.scrollX *= ratio
      this.scrollY *= ratio
    }
    this.clampScroll()
    this.textWidthCache.clear()
    this.wrapCache.clear()
    this.requestDraw()
  }

  /** 以画布内坐标 (cx, cy) 为锚点缩放（双指捏合），让锚点下的内容保持不动 */
  zoomAt(zoom: number, cx: number, cy: number): void {
    const next = clamp(Math.round(zoom * 100) / 100, 0.5, 2)
    if (next === this.zoom) return
    const prev = this.zoom
    const ratio = next / prev
    const ax = Math.max(0, cx - HEADER_WIDTH - this.freezeWidth)
    const ay = Math.max(0, cy - HEADER_HEIGHT - this.freezeHeight)
    this.scrollX = ratio * this.scrollX + (ratio - 1) * ax
    this.scrollY = ratio * this.scrollY + (ratio - 1) * ay
    this.zoom = next
    this.clampScroll()
    this.textWidthCache.clear()
    this.wrapCache.clear()
    this.requestDraw()
  }

  hScrollbarMetrics(): ScrollbarMetrics | null {
    const max = this.maxScrollX
    if (max <= 0) return null
    const trackX = HEADER_WIDTH
    const trackW = this.width - HEADER_WIDTH - 2
    if (trackW <= 20) return null
    const viewport = this.scrollViewportX
    const ratio = clamp(viewport / (max + viewport), 0, 1)
    const thumbW = Math.min(trackW, Math.max(MIN_SCROLLBAR_THUMB, trackW * ratio))
    const pos = (this.scrollX / max) * (trackW - thumbW)
    return { track: trackX, trackSize: trackW, thumb: trackX + pos, thumbSize: thumbW }
  }

  vScrollbarMetrics(): ScrollbarMetrics | null {
    const max = this.maxScrollY
    if (max <= 0) return null
    const trackY = HEADER_HEIGHT
    const trackH = this.height - HEADER_HEIGHT - 2
    if (trackH <= 20) return null
    const viewport = this.scrollViewportY
    const ratio = clamp(viewport / (max + viewport), 0, 1)
    const thumbH = Math.min(trackH, Math.max(MIN_SCROLLBAR_THUMB, trackH * ratio))
    const pos = (this.scrollY / max) * (trackH - thumbH)
    return { track: trackY, trackSize: trackH, thumb: trackY + pos, thumbSize: thumbH }
  }

  scrollFromHScrollbar(x: number, grab = 0): void {
    const metrics = this.hScrollbarMetrics()
    if (!metrics) return
    const span = metrics.trackSize - metrics.thumbSize
    if (span <= 0) return
    const ratio = clamp((x - grab - metrics.track) / span, 0, 1)
    this.scrollX = ratio * this.maxScrollX
    this.requestDraw()
  }

  scrollFromVScrollbar(y: number, grab = 0): void {
    const metrics = this.vScrollbarMetrics()
    if (!metrics) return
    const span = metrics.trackSize - metrics.thumbSize
    if (span <= 0) return
    const ratio = clamp((y - grab - metrics.track) / span, 0, 1)
    this.scrollY = ratio * this.maxScrollY
    this.requestDraw()
  }

  // ------------------------------------------------------------------ 绘制

  draw(): void {
    const { ctx } = this
    if (!this.width || !this.height) return
    const drawStart = perfNow()
    const drawSheet = this.sheet
    const sheetChanged = drawSheet.id !== this.lastDrawSheetId
    this.lastDrawSheetId = drawSheet.id
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.width, this.height)
    ctx.fillStyle = this.theme.background
    ctx.fillRect(0, 0, this.width, this.height)

    const left = HEADER_WIDTH
    const top = HEADER_HEIGHT
    const bodyW = Math.max(0, this.width - left)
    const bodyH = Math.max(0, this.height - top)
    if (bodyW <= 0 || bodyH <= 0) return

    const sheet = this.sheet
    const fw = Math.min(this.freezeWidth, bodyW)
    const fh = Math.min(this.freezeHeight, bodyH)

    const cols = this.visibleCols()
    const rows = this.visibleRows()
    const setupMs = perfNow() - drawStart
    const contentStart = perfNow()
    const frozenCols = cols.filter((c) => c.c < sheet.freezeCols)
    const scrollCols = cols.filter((c) => c.c >= sheet.freezeCols)
    const frozenRows = rows.filter((r) => r.r < sheet.freezeRows)
    const scrollRows = rows.filter((r) => r.r >= sheet.freezeRows)

    const scrollClip = { x: left + fw, y: top + fh, w: bodyW - fw, h: bodyH - fh }
    const topClip = { x: left + fw, y: top, w: bodyW - fw, h: fh }
    const leftClip = { x: left, y: top + fh, w: fw, h: bodyH - fh }
    const cornerClip = { x: left, y: top, w: fw, h: fh }

    this.drawQuadrant(scrollRows, scrollCols, scrollClip)
    this.drawQuadrant(frozenRows, scrollCols, topClip)
    this.drawQuadrant(scrollRows, frozenCols, leftClip)
    this.drawQuadrant(frozenRows, frozenCols, cornerClip)

    this.drawLinkCells()
    const contentMs = perfNow() - contentStart
    const overlayStart = perfNow()

    // 冻结分隔线
    ctx.save()
    ctx.strokeStyle = this.theme.freezeLine
    ctx.lineWidth = 1
    if (sheet.freezeCols > 0 && fw > 0) {
      const x = Math.round(left + fw) + 0.5
      ctx.beginPath()
      ctx.moveTo(x, top)
      ctx.lineTo(x, this.height)
      ctx.stroke()
    }
    if (sheet.freezeRows > 0 && fh > 0) {
      const y = Math.round(top + fh) + 0.5
      ctx.beginPath()
      ctx.moveTo(left, y)
      ctx.lineTo(this.width, y)
      ctx.stroke()
    }
    ctx.restore()

    this.drawOverlays()
    this.drawSelection()
    this.drawHeaders()
    this.drawScrollbars()

    if (this.resizeGuide) this.drawResizeGuide()
    const overlayMs = perfNow() - overlayStart
    const totalMs = perfNow() - drawStart
    if (sheetChanged || totalMs >= 16 || setupMs >= 8) {
      perfLog('renderer.draw', {
        sheet: sheet.name,
        sheetChanged,
        rows: rows.length,
        cols: cols.length,
        cells: rows.length * cols.length,
        freezeRows: sheet.freezeRows,
        freezeCols: sheet.freezeCols,
        scrollX: Math.round(this.scrollX),
        scrollY: Math.round(this.scrollY),
        findCells: this.findCells.length,
        dupCells: this.dupCells.length,
        diffs: this.diffCells.length,
        setupMs: Math.round(setupMs * 10) / 10,
        contentMs: Math.round(contentMs * 10) / 10,
        overlayMs: Math.round(overlayMs * 10) / 10,
        totalMs: Math.round(totalMs * 10) / 10,
      })
    }
  }

  private drawQuadrant(rows: VisibleRow[], cols: VisibleCol[], clip: Rect): void {
    if (!rows.length || !cols.length || clip.w <= 0 || clip.h <= 0) return
    const { ctx } = this
    const sheet = this.sheet
    const styles = this.model.workbook.styles

    ctx.save()
    ctx.beginPath()
    ctx.rect(clip.x, clip.y, clip.w, clip.h)
    ctx.clip()

    // 1. 背景（用户填充色 + 查找 / 校验高亮都画在文字下方，避免遮住内容）
    const find = this.findLookup()
    const dup = this.dupUnique ? null : this.dupLookup()
    for (const row of rows) {
      for (const col of cols) {
        const merge = sheet.getMergeAt(row.r, col.c)
        const rr = merge ? merge.r1 : row.r
        const cc = merge ? merge.c1 : col.c
        const cell = sheet.get(rr, cc)
        const style = styles.get(cell?.s)
        const matched = find !== null && find.has(key(rr, cc))
        const dupHit = dup !== null && dup.has(key(rr, cc))
        if (!style?.bg && !matched && !dupHit) continue
        const rect = merge
          ? this.mergeRect(merge)
          : { x: col.x, y: row.y, w: col.w, h: row.h }
        if (style?.bg) {
          ctx.fillStyle = style.bg
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
        }
        if (matched) {
          ctx.fillStyle = this.theme.findCellBg
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
        }
        if (dupHit) {
          ctx.fillStyle = this.theme.dupCellBg
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
        }
      }
    }

    // 2. 网格线
    ctx.strokeStyle = this.theme.gridLine
    ctx.lineWidth = 1
    ctx.beginPath()
    for (const row of rows) {
      for (const col of cols) {
        const merge = sheet.getMergeAt(row.r, col.c)
        const isRightEdge = !merge || col.c === merge.c2
        const isBottomEdge = !merge || row.r === merge.r2
        if (isRightEdge) {
          const x = Math.round(col.x + col.w) + 0.5
          ctx.moveTo(x, row.y)
          ctx.lineTo(x, row.y + row.h)
        }
        if (isBottomEdge) {
          const y = Math.round(row.y + row.h) + 0.5
          ctx.moveTo(col.x, y)
          ctx.lineTo(col.x + col.w, y)
        }
      }
    }
    ctx.stroke()

    // 3. 文本（跨冻结区的合并单元格按象限分段绘制，避免被裁掉）
    const drawnMerges = new Set<number>()
    for (const row of rows) {
      for (const col of cols) {
        const merge = sheet.getMergeAt(row.r, col.c)
        if (merge) {
          const mk = merge.r1 * MAX_COLS + merge.c1
          if (drawnMerges.has(mk)) continue
          drawnMerges.add(mk)
        }
        const rect = merge
          ? this.mergeRect(merge)
          : { x: col.x, y: row.y, w: col.w, h: row.h }
        const cell = merge ? sheet.get(merge.r1, merge.c1) : sheet.get(row.r, col.c)
        const rr = merge ? merge.r1 : row.r
        const cc = merge ? merge.c1 : col.c
        this.drawCellText(rr, cc, rect, cell, clip)
      }
    }

    // 4. 自定义边框（按共享边界只画一次，较粗线型优先）
    this.drawCellBorders(rows, cols)

    ctx.restore()
  }

  private drawCellText(
    r: number,
    c: number,
    rect: Rect,
    cell: Cell | undefined,
    clip: Rect,
  ): void {
    if (!cell) return
    if (this.editingCell && this.editingCell.r === r && this.editingCell.c === c) return
    const { ctx } = this
    const style = this.model.workbook.styles.get(cell.s)
    const computed =
      cell.f !== undefined
        ? this.model.engine.getComputed(this.sheet, r, c, cell)
        : { value: (cell.v ?? null) as string | number | boolean | null, error: null }
    const isNumeric = !computed.error && typeof computed.value === 'number'
    const isBoolean = !computed.error && typeof computed.value === 'boolean'
    const text = computed.error
      ? computed.error
      : computed.value === null || computed.value === undefined
        ? ''
        : typeof computed.value === 'number'
          ? formatNumber(computed.value, style.numFmt)
          : typeof computed.value === 'boolean'
            ? computed.value
              ? 'TRUE'
              : 'FALSE'
            : String(computed.value)
    if (!text) return

    const fontSize = (style.fontSize ?? 13) * this.zoom
    const font = `${style.italic ? 'italic ' : ''}${style.bold ? '600 ' : ''}${fontSize}px ${
      style.fontFamily ?? this.fontFamily
    }`
    ctx.font = font
    ctx.fillStyle = computed.error ? this.theme.danger : style.color ?? this.theme.text
    ctx.textBaseline = 'middle'

    const align = style.hAlign ?? (isNumeric ? 'right' : isBoolean ? 'center' : 'left')
    const vAlign = style.vAlign ?? 'middle'
    const padX = 7
    const innerW = Math.max(4, rect.w - padX * 2)
    let drawText = text
    let targetRect = rect

    if (style.wrap) {
      const lines = this.wrapText(text, font, innerW)
      const lineHeight = fontSize * 1.32
      const maxLines = Math.max(1, Math.floor((rect.h - 4) / lineHeight))
      const visible = lines.slice(0, maxLines)
      const totalH = visible.length * lineHeight
      let baseY: number
      if (vAlign === 'top') baseY = rect.y + 2 + lineHeight / 2
      else if (vAlign === 'bottom') baseY = rect.y + rect.h - 2 - totalH + lineHeight / 2
      else baseY = rect.y + rect.h / 2 - totalH / 2 + lineHeight / 2

      ctx.save()
      ctx.beginPath()
      ctx.rect(Math.max(rect.x, clip.x), Math.max(rect.y, clip.y), Math.min(rect.w, clip.w), Math.min(rect.h, clip.h))
      ctx.clip()
      for (let i = 0; i < visible.length; i++) {
        const line = visible[i]
        const width = this.measure(line, font)
        let x = rect.x + padX
        if (align === 'center') x = rect.x + rect.w / 2 - width / 2
        else if (align === 'right') x = rect.x + rect.w - padX - width
        const y = baseY + i * lineHeight
        ctx.fillText(line, x, y)
        if (style.underline || style.strike) {
          this.drawDecoration(x, y, width, fontSize, style)
        }
      }
      ctx.restore()
      return
    }

    const measured = this.measure(text, font)
    if (measured > innerW) {
      if (isNumeric) {
        const hashW = Math.max(1, this.measure('#', font))
        drawText = '#'.repeat(Math.max(1, Math.floor(innerW / hashW)))
      } else if (align === 'left' || align === 'center') {
        targetRect = this.overflowRect(r, c, rect, measured + padX * 2, align)
      } else {
        targetRect = this.overflowRect(r, c, rect, measured + padX * 2, align)
      }
    }

    ctx.save()
    ctx.beginPath()
    const cx = Math.max(targetRect.x, clip.x)
    const cy = Math.max(targetRect.y, clip.y)
    const cw = Math.min(targetRect.x + targetRect.w, clip.x + clip.w) - cx
    const ch = Math.min(targetRect.y + targetRect.h, clip.y + clip.h) - cy
    ctx.rect(cx, cy, Math.max(0, cw), Math.max(0, ch))
    ctx.clip()

    const finalWidth = this.measure(drawText, font)
    let x = targetRect.x + padX
    if (align === 'center') x = targetRect.x + targetRect.w / 2 - finalWidth / 2
    else if (align === 'right') x = targetRect.x + targetRect.w - padX - finalWidth
    const y = targetRect.y + targetRect.h / 2
    ctx.fillText(drawText, x, y)
    if (style.underline || style.strike) this.drawDecoration(x, y, finalWidth, fontSize, style)
    ctx.restore()
  }

  private drawDecoration(
    x: number,
    y: number,
    width: number,
    fontSize: number,
    style: CellStyle,
  ): void {
    const { ctx } = this
    if (style.strike) {
      ctx.strokeStyle = style.color ?? this.theme.text
      ctx.lineWidth = Math.max(1, fontSize / 14)
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + width, y)
      ctx.stroke()
    }
    if (style.underline) {
      ctx.strokeStyle = style.color ?? this.theme.text
      ctx.lineWidth = Math.max(1, fontSize / 14)
      ctx.beginPath()
      ctx.moveTo(x, y + fontSize * 0.5)
      ctx.lineTo(x + width, y + fontSize * 0.5)
      ctx.stroke()
    }
  }

  private overflowRect(r: number, c: number, rect: Rect, needed: number, align: string): Rect {
    if (this.sheet.getMergeAt(r, c)) return rect
    let x = rect.x
    let w = rect.w
    if (align === 'right') {
      for (let cc = c - 1; cc >= 0 && w < needed; cc--) {
        if (this.sheet.get(r, cc) || this.sheet.getMergeAt(r, cc)) break
        const cw = this.colWidth(cc)
        x -= cw
        w += cw
      }
    } else {
      for (let cc = c + 1; cc < MAX_COLS && w < needed; cc++) {
        if (this.sheet.get(r, cc) || this.sheet.getMergeAt(r, cc)) break
        w += this.colWidth(cc)
      }
    }
    return { x, y: rect.y, w, h: rect.h }
  }

  /** 单元格在指定边上的实际边框；合并单元格只在合并区外沿生效 */
  private borderAt(r: number, c: number, side: keyof Borders): BorderSide | null {
    if (r < 0 || c < 0 || r >= MAX_ROWS || c >= MAX_COLS) return null
    const sheet = this.sheet
    const merge = sheet.getMergeAt(r, c)
    if (merge) {
      if (side === 'top' && r !== merge.r1) return null
      if (side === 'bottom' && r !== merge.r2) return null
      if (side === 'left' && c !== merge.c1) return null
      if (side === 'right' && c !== merge.c2) return null
    }
    const cell = merge ? sheet.get(merge.r1, merge.c1) : sheet.get(r, c)
    if (!cell || cell.s === undefined) return null
    const border = this.model.workbook.styles.get(cell.s).borders?.[side]
    if (!border || border.style === 'none') return null
    return border
  }

  /** 共享边两侧都有边框时取更重的一条，保证同一位置不会叠画两条线 */
  private winningBorder(a: BorderSide | null, b: BorderSide | null): BorderSide | null {
    if (!a) return b
    if (!b) return a
    return BORDER_RANK[a.style] >= BORDER_RANK[b.style] ? a : b
  }

  /**
   * 自定义边框：按单元格共享边界绘制，每条边只画一次。
   * 线条以边界居中并吸附到设备像素，避免相邻两格各自画一遍导致线宽翻倍、发虚。
   */
  private drawCellBorders(rows: VisibleRow[], cols: VisibleCol[]): void {
    if (!rows.length || !cols.length) return
    const { ctx } = this
    const dpr = this.dpr

    const snap = (pos: number, devWidth: number): number => {
      const dev = pos * dpr
      const center = devWidth % 2 === 1 ? Math.floor(dev) + 0.5 : Math.round(dev)
      return center / dpr
    }

    const strokeRun = (
      axis: 'h' | 'v',
      from: number,
      to: number,
      boundary: number,
      border: BorderSide,
    ): void => {
      const stroke = BORDER_STROKES[border.style]
      if (!stroke.width) return
      ctx.strokeStyle = border.color || this.theme.border
      if (border.style === 'double') {
        const devWidth = Math.max(1, Math.round(dpr))
        ctx.lineWidth = devWidth / dpr
        ctx.setLineDash([])
        for (const offset of [-1, 1]) {
          const p = snap(boundary + offset, devWidth)
          ctx.beginPath()
          if (axis === 'h') {
            ctx.moveTo(from, p)
            ctx.lineTo(to, p)
          } else {
            ctx.moveTo(p, from)
            ctx.lineTo(p, to)
          }
          ctx.stroke()
        }
        return
      }
      const devWidth = Math.max(1, Math.round(stroke.width * dpr))
      ctx.lineWidth = devWidth / dpr
      ctx.setLineDash(stroke.dash)
      const p = snap(boundary, devWidth)
      ctx.beginPath()
      if (axis === 'h') {
        ctx.moveTo(from, p)
        ctx.lineTo(to, p)
      } else {
        ctx.moveTo(p, from)
        ctx.lineTo(p, to)
      }
      ctx.stroke()
    }

    ctx.save()
    ctx.lineCap = 'butt'

    // 横向边界：每个可见行的上沿 + 最后可见行的下沿
    const horizontal = (rAbove: number, rBelow: number, y: number): void => {
      let run: BorderSide | null = null
      let runKey = ''
      let start = 0
      let end = 0
      const flush = (): void => {
        if (run) strokeRun('h', start, end, y, run)
        run = null
      }
      for (const col of cols) {
        const win = this.winningBorder(
          this.borderAt(rAbove, col.c, 'bottom'),
          this.borderAt(rBelow, col.c, 'top'),
        )
        const key = win ? `${win.style}|${win.color}` : ''
        if (win && run && key === runKey && Math.abs(col.x - end) < 0.01) {
          end = col.x + col.w
        } else {
          flush()
          if (win) {
            run = win
            runKey = key
            start = col.x
            end = col.x + col.w
          }
        }
      }
      flush()
    }
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      horizontal(row.r - 1, row.r, row.y)
      if (i === rows.length - 1) horizontal(row.r, row.r + 1, row.y + row.h)
    }

    // 纵向边界：每个可见列的左沿 + 最后可见列的右沿
    const vertical = (cLeft: number, cRight: number, x: number): void => {
      let run: BorderSide | null = null
      let runKey = ''
      let start = 0
      let end = 0
      const flush = (): void => {
        if (run) strokeRun('v', start, end, x, run)
        run = null
      }
      for (const row of rows) {
        const win = this.winningBorder(
          this.borderAt(row.r, cLeft, 'right'),
          this.borderAt(row.r, cRight, 'left'),
        )
        const key = win ? `${win.style}|${win.color}` : ''
        if (win && run && key === runKey && Math.abs(row.y - end) < 0.01) {
          end = row.y + row.h
        } else {
          flush()
          if (win) {
            run = win
            runKey = key
            start = row.y
            end = row.y + row.h
          }
        }
      }
      flush()
    }
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i]
      vertical(col.c - 1, col.c, col.x)
      if (i === cols.length - 1) vertical(col.c, col.c + 1, col.x + col.w)
    }

    ctx.restore()
  }

  /** 依次在四个冻结象限内执行绘制，避免滚动区内容（选区 / 校验 / 对比标记）盖到冻结行列上 */
  private forEachQuadrant(
    draw: (rowFrozen: boolean, colFrozen: boolean) => void,
  ): void {
    const left = HEADER_WIDTH
    const top = HEADER_HEIGHT
    const bodyW = Math.max(0, this.width - left)
    const bodyH = Math.max(0, this.height - top)
    const fw = Math.min(this.freezeWidth, bodyW)
    const fh = Math.min(this.freezeHeight, bodyH)
    const quads: Array<{ rowFrozen: boolean; colFrozen: boolean; clip: Rect }> = [
      {
        rowFrozen: false,
        colFrozen: false,
        clip: { x: left + fw, y: top + fh, w: bodyW - fw, h: bodyH - fh },
      },
      {
        rowFrozen: true,
        colFrozen: false,
        clip: { x: left + fw, y: top, w: bodyW - fw, h: fh },
      },
      {
        rowFrozen: false,
        colFrozen: true,
        clip: { x: left, y: top + fh, w: fw, h: bodyH - fh },
      },
      {
        rowFrozen: true,
        colFrozen: true,
        clip: { x: left, y: top, w: fw, h: fh },
      },
    ]
    for (const q of quads) {
      if (q.clip.w <= 0 || q.clip.h <= 0) continue
      const { ctx } = this
      ctx.save()
      ctx.beginPath()
      ctx.rect(q.clip.x, q.clip.y, q.clip.w, q.clip.h)
      ctx.clip()
      draw(q.rowFrozen, q.colFrozen)
      ctx.restore()
    }
  }

  private rangeInQuadrant(range: Range, rowFrozen: boolean, colFrozen: boolean): boolean {
    const fr = this.sheet.freezeRows
    const fc = this.sheet.freezeCols
    return (
      (rowFrozen ? range.r1 < fr : range.r2 >= fr) &&
      (colFrozen ? range.c1 < fc : range.c2 >= fc)
    )
  }

  /** 查找匹配单元格集合，按 findCells 引用缓存，滚动重绘时不重复构建 */
  private findLookup(): Set<number> | null {
    if (this.findSetSource !== this.findCells) {
      const start = perfNow()
      this.findSetSource = this.findCells
      this.findSet = this.findCells.length
        ? new Set(this.findCells.map((pos) => key(pos.r, pos.c)))
        : null
      perfLogIfSlow('renderer.findLookup', start, 4, {
        sheet: this.sheet.name,
        cells: this.findCells.length,
      })
    }
    return this.findSet
  }

  /** 校验标记单元格集合，同样按引用缓存，滚动重绘时不重复构建 */
  private dupLookup(): Set<number> | null {
    if (this.dupSetSource !== this.dupCells) {
      this.dupSetSource = this.dupCells
      this.dupSet = this.dupCells.length
        ? new Set(this.dupCells.map((pos) => key(pos.r, pos.c)))
        : null
    }
    return this.dupSet
  }

  /** 查找匹配 / 校验标记 / 公式引用高亮 */
  private drawOverlays(): void {
    if (
      (!this.formulaRefs.length &&
        !this.diffCells.length &&
        !(this.dupUnique && this.dupCells.length) &&
        !this.pointRange) ||
      !this.width
    ) {
      return
    }
    const { ctx } = this
    const left = HEADER_WIDTH
    const top = HEADER_HEIGHT
    const fr = this.sheet.freezeRows
    const fc = this.sheet.freezeCols
    const inQuad = (r: number, c: number, rowFrozen: boolean, colFrozen: boolean) =>
      (r < fr) === rowFrozen && (c < fc) === colFrozen
    this.forEachQuadrant((rowFrozen, colFrozen) => {
      if (this.diffCells.length) {
        ctx.strokeStyle = this.theme.danger
        ctx.lineWidth = 2
        let drawn = 0
        for (const pos of this.diffCells) {
          if (drawn++ > 4000) break
          if (!inQuad(pos.r, pos.c, rowFrozen, colFrozen)) continue
          const rect = this.cellRect(pos.r, pos.c)
          if (rect.x > this.width || rect.y > this.height) continue
          if (rect.x + rect.w < left || rect.y + rect.h < top) continue
          ctx.strokeRect(rect.x + 1, rect.y + 1, Math.max(0, rect.w - 2), Math.max(0, rect.h - 2))
        }
      }

      if (this.dupUnique && this.dupCells.length) {
        ctx.strokeStyle = this.theme.dupBorder
        ctx.lineWidth = 1.5
        ctx.setLineDash([3, 2])
        let drawn = 0
        for (const pos of this.dupCells) {
          if (!inQuad(pos.r, pos.c, rowFrozen, colFrozen)) continue
          const rect = this.cellRect(pos.r, pos.c)
          if (rect.x > this.width || rect.y > this.height) continue
          if (rect.x + rect.w < left || rect.y + rect.h < top) continue
          if (drawn++ >= 4000) break
          ctx.strokeRect(rect.x + 1, rect.y + 1, Math.max(0, rect.w - 2), Math.max(0, rect.h - 2))
        }
        ctx.setLineDash([])
      }

      if (this.formulaRefs.length) {
        for (const range of this.formulaRefs) {
          if (!this.rangeInQuadrant(range, rowFrozen, colFrozen)) continue
          const rect = this.rangeRect(range)
          if (rect.x + rect.w < left || rect.y + rect.h < top) continue
          if (rect.x > this.width || rect.y > this.height) continue
          ctx.fillStyle = this.theme.selectionFill
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
          ctx.strokeStyle = this.theme.selectionBorder
          ctx.lineWidth = 1.5
          ctx.setLineDash([4, 3])
          ctx.strokeRect(rect.x + 1, rect.y + 1, Math.max(0, rect.w - 2), Math.max(0, rect.h - 2))
          ctx.setLineDash([])
        }
      }

      if (
        this.pointRange &&
        this.rangeInQuadrant(this.pointRange, rowFrozen, colFrozen)
      ) {
        const rect = this.rangeRect(this.pointRange)
        ctx.fillStyle = this.theme.selectionFill
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
        ctx.strokeStyle = this.theme.selectionBorder
        ctx.lineWidth = 1.5
        ctx.setLineDash([4, 3])
        ctx.strokeRect(rect.x + 1, rect.y + 1, Math.max(0, rect.w - 2), Math.max(0, rect.h - 2))
        ctx.setLineDash([])
      }
    })
  }

  /** 按住 Alt 时，仅把鼠标所在的关联单元格轻微置灰，提示可点击 */
  private drawLinkCells(): void {
    if (!this.altDown || !this.hoverCell) return
    const hover = this.hoverCell
    const inLink = this.linkRanges.some(
      (range) => hover.c === range.c1 && hover.r >= range.r1 && hover.r <= range.r2,
    )
    if (!inLink) return
    const { ctx } = this
    const left = HEADER_WIDTH
    const top = HEADER_HEIGHT
    const fr = this.sheet.freezeRows
    const fc = this.sheet.freezeCols
    const rect = this.cellRect(hover.r, hover.c)
    if (rect.y > this.height || rect.y + rect.h < top) return
    const rowFrozen = hover.r < fr
    const colFrozen = hover.c < fc
    const bodyW = Math.max(0, this.width - left)
    const bodyH = Math.max(0, this.height - top)
    const fw = Math.min(this.freezeWidth, bodyW)
    const fh = Math.min(this.freezeHeight, bodyH)
    const clip = {
      x: colFrozen ? left : left + fw,
      y: rowFrozen ? top : top + fh,
      w: colFrozen ? fw : bodyW - fw,
      h: rowFrozen ? fh : bodyH - fh,
    }
    if (clip.w <= 0 || clip.h <= 0) return
    ctx.save()
    ctx.beginPath()
    ctx.rect(clip.x, clip.y, clip.w, clip.h)
    ctx.clip()
    ctx.fillStyle = this.theme.selectionFill
    ctx.fillRect(rect.x + 1, rect.y + 1, Math.max(0, rect.w - 2), Math.max(0, rect.h - 2))
    ctx.restore()
  }

  private drawSelection(): void {
    const { ctx } = this
    const sheet = this.sheet
    const sel = this.model.selection
    if (!sel.ranges.length) return
    const left = HEADER_WIDTH
    const top = HEADER_HEIGHT
    const fr = sheet.freezeRows
    const fc = sheet.freezeCols
    const primaryRange = sel.ranges[0]
    const primary = this.rangeRect(primaryRange)
    const active = this.cellRect(sel.active.r, sel.active.c)
    const cut = this.model.cutRange
    const cutRect = cut && cut.sheetId === sheet.id ? this.rangeRect(cut.range) : null
    const fillRect = this.fillPreview ? this.rangeRect(this.fillPreview) : null

    this.forEachQuadrant((rowFrozen, colFrozen) => {
      for (let i = 0; i < sel.ranges.length; i++) {
        const range = sel.ranges[i]
        if (!this.rangeInQuadrant(range, rowFrozen, colFrozen)) continue
        const raw = this.rangeRect(range)
        const x = Math.max(left, raw.x)
        const y = Math.max(top, raw.y)
        const w = Math.min(raw.x + raw.w, this.width) - x
        const h = Math.min(raw.y + raw.h, this.height) - y
        if (w <= 0 || h <= 0) continue
        ctx.fillStyle = this.theme.selectionFill
        const single = range.r1 === range.r2 && range.c1 === range.c2
        if (i === 0 && !single) {
          // 主选区留出活动单元格（起点）不填充，呈现 Excel 的白色活动单元格
          const ax = Math.max(x, active.x)
          const ay = Math.max(y, active.y)
          const aw = Math.min(x + w, active.x + active.w) - ax
          const ah = Math.min(y + h, active.y + active.h) - ay
          if (aw > 0 && ah > 0) {
            if (ay > y) ctx.fillRect(x, y, w, ay - y)
            if (ay + ah < y + h) ctx.fillRect(x, ay + ah, w, y + h - (ay + ah))
            if (ax > x) ctx.fillRect(x, ay, ax - x, ah)
            if (ax + aw < x + w) ctx.fillRect(ax + aw, ay, x + w - (ax + aw), ah)
          } else {
            ctx.fillRect(x, y, w, h)
          }
        } else if (!single) {
          ctx.fillRect(x, y, w, h)
        }
      }

      if (fillRect && this.fillPreview && this.rangeInQuadrant(this.fillPreview, rowFrozen, colFrozen)) {
        ctx.strokeStyle = this.theme.selectionBorder
        ctx.lineWidth = 1.5
        ctx.setLineDash([5, 3])
        ctx.strokeRect(fillRect.x + 0.5, fillRect.y + 0.5, fillRect.w, fillRect.h)
        ctx.setLineDash([])
      }

      if (this.rangeInQuadrant(primaryRange, rowFrozen, colFrozen)) {
        ctx.strokeStyle = this.theme.selectionBorder
        ctx.lineWidth = 2
        ctx.strokeRect(primary.x + 1, primary.y + 1, Math.max(0, primary.w - 2), Math.max(0, primary.h - 2))
      }

      if ((sel.active.r < fr) === rowFrozen && (sel.active.c < fc) === colFrozen) {
        ctx.strokeStyle = this.theme.activeBorder
        ctx.lineWidth = 2
        ctx.strokeRect(active.x + 1, active.y + 1, Math.max(0, active.w - 2), Math.max(0, active.h - 2))
      }

      if (
        !this.editingCell &&
        (primaryRange.r2 < fr) === rowFrozen &&
        (primaryRange.c2 < fc) === colFrozen
      ) {
        const hx = primary.x + primary.w
        const hy = primary.y + primary.h
        if (hx >= left && hy >= top && hx <= this.width && hy <= this.height) {
          const size = 6
          ctx.fillStyle = this.theme.handle
          ctx.fillRect(hx - size / 2, hy - size / 2, size, size)
          ctx.strokeStyle = this.theme.handleBorder
          ctx.lineWidth = 1
          ctx.strokeRect(hx - size / 2, hy - size / 2, size, size)
        }
      }

      // 剪切区域虚线
      if (cutRect && cut && this.rangeInQuadrant(cut.range, rowFrozen, colFrozen)) {
        ctx.strokeStyle = this.theme.danger
        ctx.lineWidth = 1.5
        ctx.setLineDash([4, 3])
        ctx.strokeRect(
          cutRect.x + 1.5,
          cutRect.y + 1.5,
          Math.max(0, cutRect.w - 3),
          Math.max(0, cutRect.h - 3),
        )
        ctx.setLineDash([])
      }
    })
  }

  private drawHeaders(): void {
    const { ctx } = this
    const sheet = this.sheet
    const cols = this.visibleCols()
    const rows = this.visibleRows()
    const left = HEADER_WIDTH
    const top = HEADER_HEIGHT
    const fw = Math.min(this.freezeWidth, this.width - left)
    const fh = Math.min(this.freezeHeight, this.height - top)

    // 角标
    ctx.fillStyle = this.theme.headerBg
    ctx.fillRect(0, 0, left, top)
    ctx.strokeStyle = this.theme.headerBorder
    ctx.lineWidth = 1
    ctx.strokeRect(0.5, 0.5, left, top)

    // 列头背景
    ctx.fillStyle = this.theme.headerBg
    ctx.fillRect(left, 0, this.width - left, top)

    const scrollCols = cols.filter((c) => c.c >= sheet.freezeCols)
    const frozenCols = cols.filter((c) => c.c < sheet.freezeCols)
    this.paintColumnHeaders(scrollCols, left + fw, this.width - left - fw)
    this.paintColumnHeaders(frozenCols, left, fw)

    // 行头背景
    ctx.fillStyle = this.theme.headerBg
    ctx.fillRect(0, top, left, this.height - top)
    const scrollRows = rows.filter((r) => r.r >= sheet.freezeRows)
    const frozenRows = rows.filter((r) => r.r < sheet.freezeRows)
    this.paintRowHeaders(scrollRows, top + fh, this.height - top - fh)
    this.paintRowHeaders(frozenRows, top, fh)

    // 行列头分隔线
    ctx.strokeStyle = this.theme.headerBorder
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(left + 0.5, 0)
    ctx.lineTo(left + 0.5, this.height)
    ctx.moveTo(0, top + 0.5)
    ctx.lineTo(this.width, top + 0.5)
    ctx.stroke()

    if (sheet.freezeCols > 0 && fw > 0) {
      ctx.strokeStyle = this.theme.freezeLine
      ctx.beginPath()
      ctx.moveTo(Math.round(left + fw) + 0.5, 0)
      ctx.lineTo(Math.round(left + fw) + 0.5, this.height)
      ctx.stroke()
    }
    if (sheet.freezeRows > 0 && fh > 0) {
      ctx.strokeStyle = this.theme.freezeLine
      ctx.beginPath()
      ctx.moveTo(0, Math.round(top + fh) + 0.5)
      ctx.lineTo(this.width, Math.round(top + fh) + 0.5)
      ctx.stroke()
    }

    if (this.hoverResize) {
      ctx.strokeStyle = this.theme.selectionBorder
      ctx.lineWidth = 2
      ctx.beginPath()
      if (this.hoverResize.axis === 'col') {
        const col = cols.find((x) => x.c === this.hoverResize!.index)
        if (col) {
          const x = Math.round(col.x + col.w) + 0.5
          ctx.moveTo(x, 0)
          ctx.lineTo(x, top)
        }
      } else {
        const row = rows.find((x) => x.r === this.hoverResize!.index)
        if (row) {
          const y = Math.round(row.y + row.h) + 0.5
          ctx.moveTo(0, y)
          ctx.lineTo(left, y)
        }
      }
      ctx.stroke()
    }
  }

  private paintColumnHeaders(cols: VisibleCol[], clipX: number, clipW: number): void {
    if (!cols.length || clipW <= 0) return
    const { ctx } = this
    const left = HEADER_WIDTH
    const top = HEADER_HEIGHT
    ctx.save()
    ctx.beginPath()
    ctx.rect(clipX, 0, clipW, top)
    ctx.clip()
    ctx.font = `500 ${11.5 * Math.min(1.15, Math.max(0.9, this.zoom))}px ${this.fontFamily}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const filterRange = this.sheet.filterRange
    const linkedCols = new Set(this.linkRanges.map((range) => range.c1))
    for (const col of cols) {
      if (col.x + col.w <= left) continue
      const selected = this.isColumnSelected(col.c)
      if (selected) {
        ctx.fillStyle = this.theme.headerActiveBg
        ctx.fillRect(col.x, 1, col.w, top - 1)
      }
      const inFilter =
        filterRange !== null && col.c >= filterRange.c1 && col.c <= filterRange.c2
      const linked = linkedCols.has(col.c) && col.w >= 40
      const shift = (inFilter ? 5 : 0) + (linked ? 6 : 0)
      ctx.fillStyle = selected ? this.theme.headerActiveText : this.theme.headerText
      ctx.fillText(colLabel(col.c), col.x + col.w / 2 - shift, top / 2 + 0.5)
      if (inFilter) {
        this.drawFilterFunnel(col, this.sheet.filterConditions.has(col.c))
      }
      if (linked) {
        this.drawLinkIcon(col, inFilter, selected ? this.theme.headerActiveText : this.theme.headerText)
      }
      ctx.strokeStyle = this.theme.headerBorder
      ctx.beginPath()
      const x = Math.round(col.x + col.w) + 0.5
      ctx.moveTo(x, 0)
      ctx.lineTo(x, top)
      ctx.stroke()
    }
    ctx.restore()
  }

  /** 列头上的关联小图标（两个相扣的链环） */
  private drawLinkIcon(col: VisibleCol, hasFilter: boolean, color: string): void {
    const { ctx } = this
    const cx = col.x + col.w - (hasFilter ? 26 : 13)
    const cy = HEADER_HEIGHT / 2 + 0.5
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = 1.2
    ctx.lineCap = 'round'
    this.roundRect(cx - 6.5, cy - 3, 8, 6, 2.5)
    ctx.stroke()
    this.roundRect(cx - 1.5, cy - 3, 8, 6, 2.5)
    ctx.stroke()
    ctx.restore()
  }

  private drawFilterFunnel(col: VisibleCol, active: boolean): void {
    const { ctx } = this
    const cx = col.x + col.w - 11
    const cy = HEADER_HEIGHT / 2 + 0.5
    ctx.save()
    ctx.fillStyle = active ? this.theme.selectionBorder : this.theme.headerText
    ctx.beginPath()
    ctx.moveTo(cx - 5, cy - 4)
    ctx.lineTo(cx + 5, cy - 4)
    ctx.lineTo(cx + 1.5, cy + 0.5)
    ctx.lineTo(cx + 1.5, cy + 4)
    ctx.lineTo(cx - 1.5, cy + 2.8)
    ctx.lineTo(cx - 1.5, cy + 0.5)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

  /** 命中表头的筛选按钮，返回列号 */
  filterButtonAt(x: number, y: number): number | null {
    if (y < 0 || y > HEADER_HEIGHT || x < HEADER_WIDTH) return null
    const filterRange = this.sheet.filterRange
    if (!filterRange) return null
    for (const col of this.visibleCols()) {
      if (col.c < filterRange.c1 || col.c > filterRange.c2) continue
      if (x >= col.x + col.w - 23 && x <= col.x + col.w - 3) return col.c
    }
    return null
  }

  private paintRowHeaders(rows: VisibleRow[], clipY: number, clipH: number): void {
    if (!rows.length || clipH <= 0) return
    const { ctx } = this
    const left = HEADER_WIDTH
    const top = HEADER_HEIGHT
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, clipY, left, clipH)
    ctx.clip()
    ctx.font = `500 11.5px ${this.fontFamily}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const row of rows) {
      if (row.y + row.h <= top) continue
      const selected = this.isRowSelected(row.r)
      if (selected) {
        ctx.fillStyle = this.theme.headerActiveBg
        ctx.fillRect(1, row.y, left - 1, row.h)
      }
      ctx.fillStyle = selected ? this.theme.headerActiveText : this.theme.headerText
      ctx.fillText(String(row.r + 1), left / 2, row.y + row.h / 2)
      ctx.strokeStyle = this.theme.headerBorder
      ctx.beginPath()
      const y = Math.round(row.y + row.h) + 0.5
      ctx.moveTo(0, y)
      ctx.lineTo(left, y)
      ctx.stroke()
    }
    ctx.restore()
  }

  private drawResizeGuide(): void {
    const guide = this.resizeGuide
    if (!guide) return
    const { ctx } = this
    const sheet = this.sheet
    ctx.save()
    ctx.strokeStyle = this.theme.selectionBorder
    ctx.lineWidth = 1.5
    ctx.setLineDash([4, 3])
    ctx.beginPath()
    if (guide.axis === 'col') {
      const x = Math.round(guide.pos) + 0.5
      ctx.moveTo(x, 0)
      ctx.lineTo(x, this.height)
    } else {
      const y = Math.round(guide.pos) + 0.5
      ctx.moveTo(0, y)
      ctx.lineTo(this.width, y)
    }
    ctx.stroke()
    ctx.setLineDash([])
    ctx.font = `500 11px ${this.fontFamily}`
    const label = guide.label
    const w = ctx.measureText(label).width + 14
    const x = guide.axis === 'col' ? guide.pos + 8 : 8
    const y = guide.axis === 'col' ? HEADER_HEIGHT + 10 : guide.pos + 8
    ctx.fillStyle = this.theme.activeBorder
    this.roundRect(x, y, w, 20, 2)
    ctx.fill()
    ctx.fillStyle = this.theme.background
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, x + w / 2, y + 10.5)
    void sheet
    ctx.restore()
  }

  private drawScrollbars(): void {
    const { ctx } = this
    const h = this.hScrollbarMetrics()
    const v = this.vScrollbarMetrics()
    const thickness = 10
    ctx.save()
    if (h) {
      const y = this.height - thickness - 2
      ctx.fillStyle = this.theme.scrollTrack
      this.roundRect(h.track, y, h.trackSize, thickness - 2, 4)
      ctx.fill()
      ctx.fillStyle = this.theme.scrollThumb
      this.roundRect(h.thumb, y, h.thumbSize, thickness - 2, 4)
      ctx.fill()
    }
    if (v) {
      const x = this.width - thickness - 2
      ctx.fillStyle = this.theme.scrollTrack
      this.roundRect(x, v.track, thickness - 2, v.trackSize, 4)
      ctx.fill()
      ctx.fillStyle = this.theme.scrollThumb
      this.roundRect(x, v.thumb, thickness - 2, v.thumbSize, 4)
      ctx.fill()
    }
    ctx.restore()
  }

  private roundRect(x: number, y: number, w: number, h: number, radius: number): void {
    const { ctx } = this
    const r = Math.min(radius, w / 2, h / 2)
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
  }

  private measure(text: string, font: string): number {
    const key = font + '\u0000' + text
    const cached = this.textWidthCache.get(key)
    if (cached !== undefined) return cached
    this.ctx.font = font
    const width = this.ctx.measureText(text).width
    if (this.textWidthCache.size > 8000) this.textWidthCache.clear()
    this.textWidthCache.set(key, width)
    return width
  }

  private wrapText(text: string, font: string, maxWidth: number): string[] {
    const key = `${font}\u0000${Math.round(maxWidth)}\u0000${text}`
    const cached = this.wrapCache.get(key)
    if (cached) return cached
    const out: string[] = []
    for (const paragraph of text.split('\n')) {
      if (!paragraph) {
        out.push('')
        continue
      }
      let line = ''
      for (const ch of paragraph) {
        const next = line + ch
        if (this.measure(next, font) > maxWidth && line) {
          out.push(line)
          line = ch
        } else {
          line = next
        }
      }
      out.push(line)
    }
    if (this.wrapCache.size > 2000) this.wrapCache.clear()
    this.wrapCache.set(key, out)
    return out
  }

  /** 以 100% 缩放测量文本宽度（用于自动列宽 / 行高） */
  measureDisplayWidth(text: string, fontSize = 13, bold = false): number {
    const font = `${bold ? '600 ' : ''}${fontSize}px ${this.fontFamily}`
    let max = 0
    for (const line of text.split('\n')) {
      max = Math.max(max, this.measure(line, font))
    }
    return max
  }

  isColumnSelected(c: number): boolean {
    return this.model.selection.ranges.some((range) => c >= range.c1 && c <= range.c2)
  }

  isRowSelected(r: number): boolean {
    return this.model.selection.ranges.some((range) => r >= range.r1 && r <= range.r2)
  }

  /** 调试 / 性能测试用：当前帧绘制单元格数量 */
  visibleCellCount(): number {
    return this.visibleRows().length * this.visibleCols().length
  }
}

export function pointInRect(x: number, y: number, rect: Rect): boolean {
  return x >= rect.x && y >= rect.y && x <= rect.x + rect.w && y <= rect.y + rect.h
}

/** 便捷：key → 行列 */
export function keyPosition(key: number): { r: number; c: number } {
  return { r: Math.floor(key / MAX_COLS), c: keyCol(key) }
}
