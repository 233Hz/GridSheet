import { cellInput, formatNumber, parseInput } from './format'
import { FormulaEngine } from './formula'
import type { ComputedCell, FormulaEngineApi } from './formula'
import { RemoteFormulaEngine, canUseFormulaWorker } from './formulaRemote'
import { History } from './history'
import { Sheet } from './sheet'
import {
  MAX_COLS,
  MAX_ROWS,
  cellLabel,
  clamp,
  keyCol,
  normRange,
  singleCellRange,
} from './types'
import type { Cell, CellStyle, LinkSide, Pos, Range, Selection, SheetLink } from './types'
import { Workbook, nextLinkId } from './workbook'
import { mergeStyle } from './style'
import { appendSheets } from './merge'
import { perfLog, perfLogDuration, perfLogIfSlow, perfNow } from './perfLog'

export interface CellEdit {
  sheet: Sheet
  r: number
  c: number
  before: Cell | null
  after: Cell | null
}

export interface CellDraft {
  r: number
  c: number
  cell: Cell | null
}

/**
 * 自动公式同步的规模上限。
 *
 * 超大公式表（例如 180 万格 + 1 万多条跨表/VLOOKUP 公式）即使按 6000 格分块，
 * HyperFormula 每写入一块都可能触发全表重算，单块可达几十秒。这里先跳过自动同步，
 * 公式单元格继续显示 xlsx 缓存值，避免切表或后台任务把页面卡死。
 */
const AUTO_SYNC_MAX_CELLS = 1_000_000
const AUTO_SYNC_MAX_FORMULAS = 50_000

/** 该表是否超过主线程公式同步的安全规模 */
export function shouldDeferFormulaSync(sheet: Sheet): boolean {
  return sheet.cells.size > AUTO_SYNC_MAX_CELLS || sheet.formulaCount > AUTO_SYNC_MAX_FORMULAS
}

function createFormulaEngine(workbook: Workbook, onResult: () => void): FormulaEngineApi {
  if (canUseFormulaWorker() && workbook.sheets.some((sheet) => sheet.formulaCount > 0 && shouldDeferFormulaSync(sheet))) {
    try {
      return new RemoteFormulaEngine(workbook, onResult)
    } catch (err) {
      console.warn('[formula] Worker 创建失败，回退到主线程引擎', err)
    }
  }
  return new FormulaEngine()
}

export interface SelectionStats {
  cells: number
  filled: number
  numeric: number
  sum: number
  average: number
  min: number
  max: number
}

export interface LinkMatch {
  linkId: string
  targetSheetId: string
  targetCol: number
  cells: Pos[]
}

function cloneCell(cell: Cell | undefined | null): Cell | null {
  if (!cell) return null
  return { v: cell.v, f: cell.f, s: cell.s }
}

function sameCell(a: Cell | null, b: Cell | null): boolean {
  if (!a || !b) return !a && !b
  return a.v === b.v && a.f === b.f && a.s === b.s
}

export class EditorModel {
  workbook: Workbook
  engine: FormulaEngineApi
  history = new History()
  activeSheetId: string
  selection: Selection
  clipboard: { range: Range; sheetId: string; matrix: (Cell | null)[][]; plain: string } | null = null
  cutRange: { sheetId: string; range: Range } | null = null
  onChange: (() => void) | null = null
  onDocumentChange: (() => void) | null = null
  private docSeq = 0
  private linkCache = new Map<string, { seq: number; map: Map<string, Pos[]> }>()

  constructor(workbook?: Workbook) {
    this.workbook = workbook ?? new Workbook()
    this.engine = createFormulaEngine(this.workbook, () => this.bump())
    for (const sheet of this.workbook.sheets) this.engine.registerSheet(sheet)
    this.activeSheetId = this.workbook.sheets[0].id
    this.selection = {
      ranges: [singleCellRange(0, 0)],
      active: { r: 0, c: 0 },
      anchor: { r: 0, c: 0 },
    }
    this.history.onChange = () => this.documentChanged()
  }

  get sheet(): Sheet {
    return this.workbook.sheetById(this.activeSheetId) ?? this.workbook.sheets[0]
  }

  getSheet(id: string): Sheet | undefined {
    return this.workbook.sheetById(id)
  }

  /** 文档版本号：每次内容变更 +1，可用于判断异步结果是否已经过期 */
  get docVersion(): number {
    return this.docSeq
  }

  bump(): void {
    this.onChange?.()
  }

  private documentChanged(): void {
    this.docSeq += 1
    this.onDocumentChange?.()
  }

  // ------------------------------------------------------------------ 选区

  normalizePos(r: number, c: number): Pos {
    r = clamp(Math.floor(r), 0, MAX_ROWS - 1)
    c = clamp(Math.floor(c), 0, MAX_COLS - 1)
    const m = this.sheet.getMergeAt(r, c)
    return m ? { r: m.r1, c: m.c1 } : { r, c }
  }

  setSelection(r: number, c: number, opts: { extend?: boolean; add?: boolean } = {}): void {
    const pos = this.normalizePos(r, c)
    if (opts.add) {
      this.selection.ranges = [singleCellRange(pos.r, pos.c), ...this.selection.ranges]
      this.selection.active = pos
      this.selection.anchor = pos
    } else if (opts.extend) {
      // 与 Excel 一致：扩展选区时活动单元格停留在起点，不在鼠标当前位置显示边框
      const anchor = this.selection.anchor
      this.selection.ranges[0] = normRange(anchor.r, anchor.c, pos.r, pos.c)
    } else {
      this.selection.ranges = [singleCellRange(pos.r, pos.c)]
      this.selection.active = pos
      this.selection.anchor = pos
    }
    this.bump()
  }

  selectRange(range: Range, opts: { add?: boolean } = {}): void {
    const r = normRange(range.r1, range.c1, range.r2, range.c2)
    if (opts.add) this.selection.ranges = [r, ...this.selection.ranges]
    else this.selection.ranges = [r]
    this.selection.active = { r: r.r1, c: r.c1 }
    this.selection.anchor = { r: r.r1, c: r.c1 }
    this.bump()
  }

  selectCols(c1: number, c2: number): void {
    this.selectRange(normRange(0, c1, MAX_ROWS - 1, c2))
  }

  selectRows(r1: number, r2: number): void {
    this.selectRange(normRange(r1, 0, r2, MAX_COLS - 1))
  }

  selectAll(): void {
    this.selectRange(normRange(0, 0, MAX_ROWS - 1, MAX_COLS - 1))
  }

  get primaryRange(): Range {
    return this.selection.ranges[0]
  }

  isSelected(r: number, c: number): boolean {
    for (const range of this.selection.ranges) {
      if (r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2) return true
    }
    return false
  }

  selectionStats(): SelectionStats {
    const range = this.primaryRange
    let filled = 0
    let numeric = 0
    let sum = 0
    let min = Infinity
    let max = -Infinity
    this.sheet.forEachInRange(range, (r, c, cell) => {
      if (cell.v !== undefined || cell.f !== undefined) filled++
      const value = this.computedValue(this.sheet, r, c, cell)
      if (typeof value === 'number' && Number.isFinite(value)) {
        numeric++
        sum += value
        if (value < min) min = value
        if (value > max) max = value
      }
    })
    const cells = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
    return {
      cells,
      filled,
      numeric,
      sum,
      average: numeric ? sum / numeric : 0,
      min: numeric ? min : 0,
      max: numeric ? max : 0,
    }
  }

  // ------------------------------------------------------------------ 值读取

  computedValue(sheet: Sheet, r: number, c: number, cell?: Cell): number | string | boolean | null {
    const target = cell ?? sheet.get(r, c)
    if (!target) return null
    if (target.f === undefined) return target.v ?? null
    const computed = this.engine.getComputed(sheet, r, c, target)
    return computed.error ? computed.error : computed.value
  }

  computedCell(sheet: Sheet, r: number, c: number): ComputedCell {
    return this.engine.getComputed(sheet, r, c, sheet.get(r, c))
  }

  styleOf(sheet: Sheet, r: number, c: number): CellStyle {
    const cell = sheet.get(r, c)
    return this.workbook.styles.get(cell?.s)
  }

  displayText(sheet: Sheet, r: number, c: number): string {
    return this.displayTextOf(sheet, r, c, sheet.get(r, c))
  }

  /** 已持有 cell 时的显示文本，避免再次按坐标查找 */
  displayTextOf(sheet: Sheet, r: number, c: number, cell: Cell | undefined): string {
    if (!cell) return ''
    const computed = this.engine.getComputed(sheet, r, c, cell)
    if (computed.error) return computed.error
    const value = computed.value
    if (value === null || value === undefined) return ''
    const style = this.workbook.styles.get(cell.s)
    if (typeof value === 'number') {
      return formatNumber(value, style.numFmt)
    }
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
    return String(value)
  }

  inputOf(sheet: Sheet, r: number, c: number): string {
    return cellInput(sheet.get(r, c))
  }

  setCellInput(sheet: Sheet, r: number, c: number, text: string): boolean {
    const before = cloneCell(sheet.get(r, c))
    const parsed = parseInput(text)
    let after: Cell | null = null
    if (parsed.cell) {
      after = { ...parsed.cell }
      let styleId = before?.s
      if (parsed.style) {
        const merged = mergeStyle(this.workbook.styles.get(styleId), parsed.style)
        styleId = this.workbook.styles.intern(merged)
      }
      if (styleId !== undefined) after.s = styleId
    } else if (before && before.s !== undefined) {
      // 清空内容但保留格式
      after = { s: before.s }
    }
    if (sameCell(before, after)) return false
    const edits: CellEdit[] = [{ sheet, r, c, before, after }]
    this.applyEdits('编辑单元格', edits, {
      coalesceKey: after?.f !== undefined ? undefined : `edit:${sheet.id}:${r}:${c}`,
    })
    return true
  }

  /** 清空区域内容；keepStyle=true 时保留单元格格式 */
  clearRange(sheet: Sheet, range: Range, keepStyle: boolean): void {
    const edits: CellEdit[] = []
    sheet.forEachInRange(range, (r, c, cell) => {
      const after = keepStyle && cell.s !== undefined ? { s: cell.s } : null
      if (!sameCell(cell, after)) edits.push({ sheet, r, c, before: cloneCell(cell), after })
    })
    if (!edits.length) return
    this.applyEdits(keepStyle ? '清除内容' : '清除', edits)
  }

  clearStyles(sheet: Sheet, range: Range): void {
    const edits: CellEdit[] = []
    sheet.forEachInRange(range, (r, c, cell) => {
      if (cell.s === undefined) return
      const after: Cell | null = cell.v !== undefined || cell.f !== undefined
        ? { v: cell.v, f: cell.f }
        : null
      edits.push({ sheet, r, c, before: cloneCell(cell), after })
    })
    if (!edits.length) return
    this.applyEdits('清除格式', edits)
  }

  applyStyle(range: Range, patch: Partial<CellStyle>, label = '设置格式'): void {
    const sheet = this.sheet
    const edits = this.styleEdits(sheet, range, patch)
    if (!edits.length) return
    this.applyEdits(label, edits)
  }

  /** 边框模式：全部 / 外框 / 无 / 单边 */
  applyBorders(
    range: Range,
    mode: 'all' | 'outer' | 'none' | 'top' | 'bottom' | 'left' | 'right',
    color = '#94a3b8',
  ): void {
    const sheet = this.sheet
    const style = (side: 'top' | 'right' | 'bottom' | 'left'): Partial<CellStyle> => {
      if (mode === 'none') {
        return {
          borders: {
            top: { style: 'none', color },
            right: { style: 'none', color },
            bottom: { style: 'none', color },
            left: { style: 'none', color },
          },
        }
      }
      const sides: Array<'top' | 'right' | 'bottom' | 'left'> = []
      if (mode === 'all') sides.push('top', 'right', 'bottom', 'left')
      else if (mode === 'top' || mode === 'bottom' || mode === 'left' || mode === 'right') {
        sides.push(mode)
      }
      const patch: Partial<CellStyle> = { borders: {} }
      for (const s of sides) (patch.borders as Record<string, unknown>)[s] = { style: 'thin', color }
      return patch
    }

    const edits: CellEdit[] = []
    const area = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
    const used = sheet.usedBounds()
    const collect = (r: number, c: number) => {
      const cell = sheet.get(r, c)
      const base = this.workbook.styles.get(cell?.s)
      let patch: Partial<CellStyle>
      if (mode === 'outer') {
        const sides: Array<'top' | 'right' | 'bottom' | 'left'> = []
        if (r === range.r1) sides.push('top')
        if (r === range.r2) sides.push('bottom')
        if (c === range.c1) sides.push('left')
        if (c === range.c2) sides.push('right')
        if (!sides.length) return
        patch = { borders: {} }
        for (const s of sides) (patch.borders as Record<string, unknown>)[s] = { style: 'thin', color }
      } else {
        patch = style('top')
      }
      const next = mergeStyle(base, patch)
      const id = this.workbook.styles.intern(next)
      let after: Cell | null
      if (cell) {
        after = { v: cell.v, f: cell.f, s: id }
        if (id === 0 && cell.v === undefined && cell.f === undefined) after = null
      } else {
        after = id === 0 ? null : { s: id }
      }
      if (!sameCell(cell ?? null, after)) {
        edits.push({ sheet, r, c, before: cloneCell(cell), after })
      }
    }
    if (area <= 30_000) {
      for (let r = range.r1; r <= range.r2; r++) {
        for (let c = range.c1; c <= range.c2; c++) collect(r, c)
      }
    } else {
      sheet.forEachInRange(
        { r1: range.r1, c1: range.c1, r2: Math.min(range.r2, used.maxRow), c2: Math.min(range.c2, used.maxCol) },
        (r, c) => collect(r, c),
      )
      if (!edits.length) collect(range.r1, range.c1)
    }
    if (!edits.length) return
    this.applyEdits('设置边框', edits)
  }

  private styleEdits(sheet: Sheet, range: Range, patch: Partial<CellStyle>): CellEdit[] {
    const edits: CellEdit[] = []
    const area = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
    const used = sheet.usedBounds()
    const collect = (r: number, c: number) => {
      const cell = sheet.get(r, c)
      const base = this.workbook.styles.get(cell?.s)
      const next = mergeStyle(base, patch)
      const id = this.workbook.styles.intern(next)
      let after: Cell | null
      if (cell) {
        after = { v: cell.v, f: cell.f, s: id }
        if (id === 0 && cell.v === undefined && cell.f === undefined) after = null
      } else {
        after = id === 0 ? null : { s: id }
      }
      if (!sameCell(cell ?? null, after)) {
        edits.push({ sheet, r, c, before: cloneCell(cell), after })
      }
    }
    if (area <= 30_000) {
      for (let r = range.r1; r <= range.r2; r++) {
        for (let c = range.c1; c <= range.c2; c++) collect(r, c)
      }
    } else {
      const rMax = Math.min(range.r2, used.maxRow)
      const cMax = Math.min(range.c2, used.maxCol)
      sheet.forEachInRange(
        { r1: range.r1, c1: range.c1, r2: rMax, c2: cMax },
        (r, c) => collect(r, c),
      )
      // 选中整列/整行且没有数据时，至少给左上角加格式，避免“看起来没生效”
      if (!edits.length && range.r1 < MAX_ROWS && range.c1 < MAX_COLS) {
        collect(range.r1, range.c1)
      }
    }
    return edits
  }

  /** 撤销后恢复样式：把单元格样式设为指定 id */
  setCellStyleId(sheet: Sheet, r: number, c: number, styleId: number | undefined): void {
    const cell = sheet.get(r, c)
    if (!cell && styleId === undefined) return
    const after: Cell | null = cell
      ? { v: cell.v, f: cell.f, s: styleId }
      : styleId !== undefined
        ? { s: styleId }
        : null
    const edits: CellEdit[] = [{ sheet, r, c, before: cloneCell(cell), after }]
    this.applyEdits('设置格式', edits)
  }

  // ------------------------------------------------------------------ 批量写入

  /** 外部（剪贴板/导入/排序）批量写入，返回是否发生变化 */
  writeCells(sheet: Sheet, drafts: CellDraft[], label = '粘贴'): boolean {
    const edits: CellEdit[] = []
    for (const d of drafts) {
      const before = cloneCell(sheet.get(d.r, d.c))
      const after = cloneCell(d.cell)
      if (!sameCell(before, after)) edits.push({ sheet, r: d.r, c: d.c, before, after })
    }
    if (!edits.length) return false
    this.applyEdits(label, edits)
    return true
  }

  /**
   * 核心写入逻辑：立即应用、同步公式引擎、记录撤销。
   */
  applyEdits(label: string, edits: CellEdit[], opts: { coalesceKey?: string } = {}): void {
    if (!edits.length) return
    const sheetSet = new Set<Sheet>()
    for (const e of edits) sheetSet.add(e.sheet)

    const hasFormula = edits.some((e) => e.after?.f !== undefined) || this.workbookHasFormulas()
    if (hasFormula && !this.engine.isRemote) {
      this.ensureAllSynced()
    }

    for (const e of edits) {
      e.sheet.setRaw(e.r, e.c, cloneCell(e.after))
    }

    const grouped = new Map<Sheet, Array<{ r: number; c: number; cell: Cell | null }>>()
    for (const e of edits) {
      let arr = grouped.get(e.sheet)
      if (!arr) {
        arr = []
        grouped.set(e.sheet, arr)
      }
      arr.push({ r: e.r, c: e.c, cell: e.after })
    }
    for (const [sheet, entries] of grouped) {
      if (hasFormula) this.engine.setCells(sheet, entries)
      else this.engine.markDirty(sheet)
    }

    this.history.push(
      {
        label,
        undo: () => this.restoreEdits(edits, true),
        redo: () => this.restoreEdits(edits, false),
      },
      opts.coalesceKey,
    )
    this.docSeq += 1
    this.bump()
  }

  private restoreEdits(edits: CellEdit[], useBefore: boolean): void {
    const sheetSet = new Set<Sheet>()
    for (const e of edits) sheetSet.add(e.sheet)
    const hasFormula = this.workbookHasFormulas()
    if (hasFormula && !this.engine.isRemote) {
      this.ensureAllSynced()
    }
    for (const e of edits) {
      e.sheet.setRaw(e.r, e.c, cloneCell(useBefore ? e.before : e.after))
    }
    const grouped = new Map<Sheet, Array<{ r: number; c: number; cell: Cell | null }>>()
    for (const e of edits) {
      let arr = grouped.get(e.sheet)
      if (!arr) {
        arr = []
        grouped.set(e.sheet, arr)
      }
      arr.push({ r: e.r, c: e.c, cell: useBefore ? e.before : e.after })
    }
    for (const [sheet, entries] of grouped) {
      if (hasFormula) this.engine.setCells(sheet, entries)
      else this.engine.markDirty(sheet)
    }
    this.docSeq += 1
    this.bump()
  }

  workbookHasFormulas(): boolean {
    for (const sheet of this.workbook.sheets) {
      if (sheet.formulaCount > 0) return true
    }
    return false
  }

  /** 把每张尚未同步的表都灌入公式引擎（跨表引用需要全量数据） */
  /** 超过规模上限的工作表不自动进入公式引擎（显示 xlsx 缓存值） */
  isFormulaSyncDeferred(sheet: Sheet): boolean {
    return shouldDeferFormulaSync(sheet)
  }

  deferredFormulaSyncSheets(): Sheet[] {
    return this.workbook.sheets.filter(
      (sheet) => sheet.formulaCount > 0 && this.isFormulaSyncDeferred(sheet),
    )
  }

  ensureAllSynced(): void {
    if (this.engine.isRemote) return
    const start = perfNow()
    const synced: string[] = []
    const deferred: string[] = []
    for (const sheet of this.workbook.sheets) {
      if (this.isFormulaSyncDeferred(sheet)) {
        if (this.engine.isDirty(sheet) || !this.engine.hasSheet(sheet)) deferred.push(sheet.name)
        continue
      }
      if (this.engine.isDirty(sheet) || !this.engine.hasSheet(sheet)) {
        synced.push(sheet.name)
        this.engine.syncSheet(sheet)
      }
    }
    perfLogIfSlow('model.ensureAllSynced', start, 20, {
      sheets: synced,
      deferred,
      active: this.sheet.name,
    })
  }

  // ------------------------------------------------------------------ 结构操作

  insertRows(at: number, count: number): void {
    const sheet = this.sheet
    sheet.clearFilter()
    const mergesBefore = sheet.merges.slice()
    const sizesBefore = new Map(sheet.rowAxis.overrides)
    // insertRows 内部已同步平移合并区和行高
    sheet.insertRows(at, count)
    this.recalcSheet(sheet)
    this.history.push({
      label: `插入 ${count} 行`,
      undo: () => {
        sheet.deleteRows(at, count)
        sheet.setMerges(mergesBefore.map((m) => ({ ...m })))
        sheet.rowAxis.load([...sizesBefore.entries()])
        this.recalcSheet(sheet)
        this.bump()
      },
      redo: () => {
        sheet.insertRows(at, count)
        this.recalcSheet(sheet)
        this.bump()
      },
    })
    this.bump()
  }

  insertCols(at: number, count: number): void {
    const sheet = this.sheet
    sheet.clearFilter()
    const mergesBefore = sheet.merges.slice()
    const sizesBefore = new Map(sheet.colAxis.overrides)
    sheet.insertCols(at, count)
    this.recalcSheet(sheet)
    this.history.push({
      label: `插入 ${count} 列`,
      undo: () => {
        sheet.deleteCols(at, count)
        sheet.setMerges(mergesBefore.map((m) => ({ ...m })))
        sheet.colAxis.load([...sizesBefore.entries()])
        this.recalcSheet(sheet)
        this.bump()
      },
      redo: () => {
        sheet.insertCols(at, count)
        this.recalcSheet(sheet)
        this.bump()
      },
    })
    this.bump()
  }

  deleteRows(at: number, count: number): void {
    const sheet = this.sheet
    sheet.clearFilter()
    const mergesBefore = sheet.merges.slice()
    const sizesBefore = new Map(sheet.rowAxis.overrides)
    const removed = sheet.deleteRows(at, count)
    this.recalcSheet(sheet)
    this.history.push({
      label: `删除 ${count} 行`,
      undo: () => {
        sheet.insertRows(at, count)
        for (const item of removed) sheet.setRaw(item.r, item.c, cloneCell(item.cell))
        sheet.setMerges(mergesBefore.map((m) => ({ ...m })))
        sheet.rowAxis.load([...sizesBefore.entries()])
        this.recalcSheet(sheet)
        this.bump()
      },
      redo: () => {
        sheet.deleteRows(at, count)
        this.recalcSheet(sheet)
        this.bump()
      },
    })
    this.bump()
  }

  deleteCols(at: number, count: number): void {
    const sheet = this.sheet
    sheet.clearFilter()
    const mergesBefore = sheet.merges.slice()
    const sizesBefore = new Map(sheet.colAxis.overrides)
    const removed = sheet.deleteCols(at, count)
    this.recalcSheet(sheet)
    this.history.push({
      label: `删除 ${count} 列`,
      undo: () => {
        sheet.insertCols(at, count)
        for (const item of removed) sheet.setRaw(item.r, item.c, cloneCell(item.cell))
        sheet.setMerges(mergesBefore.map((m) => ({ ...m })))
        sheet.colAxis.load([...sizesBefore.entries()])
        this.recalcSheet(sheet)
        this.bump()
      },
      redo: () => {
        sheet.deleteCols(at, count)
        this.recalcSheet(sheet)
        this.bump()
      },
    })
    this.bump()
  }

  private recalcSheet(sheet: Sheet): void {
    if (this.engine.isRemote) {
      this.engine.syncSheet(sheet)
      return
    }
    if (this.workbookHasFormulas() && !this.isFormulaSyncDeferred(sheet)) {
      this.engine.syncSheet(sheet)
    } else {
      this.engine.markDirty(sheet)
    }
  }

  // ------------------------------------------------------------------ 合并 / 冻结 / 尺寸

  mergeRange(range: Range): void {
    const sheet = this.sheet
    if (range.r1 === range.r2 && range.c1 === range.c2) return
    const mergesBefore = sheet.merges.slice()
    const edits: CellEdit[] = []
    sheet.forEachInRange(range, (r, c, cell) => {
      if (r === range.r1 && c === range.c1) return
      edits.push({ sheet, r, c, before: cloneCell(cell), after: null })
    })
    const hasFormula = this.workbookHasFormulas()
    if (hasFormula && !this.engine.isRemote) this.ensureAllSynced()
    for (const e of edits) sheet.setRaw(e.r, e.c, null)
    sheet.addMerge(range)
    if (hasFormula) {
      this.engine.setCells(sheet, edits.map((e) => ({ r: e.r, c: e.c, cell: null })))
    } else {
      this.engine.markDirty(sheet)
    }
    this.history.push({
      label: '合并单元格',
      undo: () => {
        sheet.setMerges(mergesBefore.map((m) => ({ ...m })))
        for (const e of edits) sheet.setRaw(e.r, e.c, cloneCell(e.before))
        this.recalcSheet(sheet)
        this.bump()
      },
      redo: () => {
        for (const e of edits) sheet.setRaw(e.r, e.c, null)
        sheet.addMerge(range)
        this.recalcSheet(sheet)
        this.bump()
      },
    })
    this.bump()
  }

  unmergeRange(range: Range): void {
    const sheet = this.sheet
    const mergesBefore = sheet.merges.slice()
    const intersects = (m: Range) =>
      !(m.r2 < range.r1 || m.r1 > range.r2 || m.c2 < range.c1 || m.c1 > range.c2)
    if (!sheet.merges.some(intersects)) return
    const applyUnmerge = () => {
      sheet.merges = sheet.merges.filter((m) => !intersects(m))
      sheet.rebuildMergeIndex()
    }
    applyUnmerge()
    this.history.push({
      label: '取消合并',
      undo: () => {
        sheet.setMerges(mergesBefore.map((m) => ({ ...m })))
        this.bump()
      },
      redo: () => {
        applyUnmerge()
        this.bump()
      },
    })
    this.bump()
  }

  setFreeze(rows: number, cols: number): void {
    const sheet = this.sheet
    const before = { rows: sheet.freezeRows, cols: sheet.freezeCols }
    sheet.freezeRows = clamp(rows, 0, 200)
    sheet.freezeCols = clamp(cols, 0, 200)
    const after = { rows: sheet.freezeRows, cols: sheet.freezeCols }
    if (before.rows === after.rows && before.cols === after.cols) return
    this.history.push({
      label: '冻结窗格',
      undo: () => {
        sheet.freezeRows = before.rows
        sheet.freezeCols = before.cols
        this.bump()
      },
      redo: () => {
        sheet.freezeRows = after.rows
        sheet.freezeCols = after.cols
        this.bump()
      },
    })
    this.bump()
  }

  setColWidth(col: number, width: number, auto = false): void {
    this.setColWidths([col], width, auto)
  }

  /** 批量设置列宽：多选整列后拖动列宽时，所有选中列使用同一宽度，只产生一条历史记录 */
  setColWidths(cols: number[], width: number, auto = false): void {
    const sheet = this.sheet
    const changes: Array<{ index: number; before: number; hadCustom: boolean }> = []
    for (const col of new Set(cols)) {
      const before = sheet.colAxis.size(col)
      const hadCustom = sheet.colAxis.hasCustom(col)
      sheet.colAxis.setSize(col, width)
      if (sheet.colAxis.size(col) === before && sheet.colAxis.hasCustom(col) === hadCustom) {
        continue
      }
      changes.push({ index: col, before, hadCustom })
    }
    if (!changes.length) return
    const apply = (restore: boolean) => {
      for (const change of changes) {
        if (!restore) sheet.colAxis.setSize(change.index, width)
        else if (change.hadCustom) sheet.colAxis.setSize(change.index, change.before)
        else sheet.colAxis.resetSize(change.index)
      }
      this.bump()
    }
    this.history.push({
      label: auto ? '自动列宽' : '调整列宽',
      undo: () => apply(true),
      redo: () => apply(false),
    })
    this.bump()
  }

  setRowHeight(row: number, height: number, auto = false): void {
    this.setRowHeights([row], height, auto)
  }

  /** 批量设置行高：多选整行后拖动行高时，所有选中行使用同一高度，只产生一条历史记录 */
  setRowHeights(rows: number[], height: number, auto = false): void {
    const sheet = this.sheet
    const changes: Array<{ index: number; before: number; hadCustom: boolean }> = []
    for (const row of new Set(rows)) {
      const before = sheet.rowAxis.size(row)
      const hadCustom = sheet.rowAxis.hasCustom(row)
      sheet.rowAxis.setSize(row, height)
      if (sheet.rowAxis.size(row) === before && sheet.rowAxis.hasCustom(row) === hadCustom) {
        continue
      }
      changes.push({ index: row, before, hadCustom })
    }
    if (!changes.length) return
    const apply = (restore: boolean) => {
      for (const change of changes) {
        if (!restore) sheet.rowAxis.setSize(change.index, height)
        else if (change.hadCustom) sheet.rowAxis.setSize(change.index, change.before)
        else sheet.rowAxis.resetSize(change.index)
      }
      this.bump()
    }
    this.history.push({
      label: auto ? '自动行高' : '调整行高',
      undo: () => apply(true),
      redo: () => apply(false),
    })
    this.bump()
  }

  // ------------------------------------------------------------------ 排序

  sortRange(range: Range, byCol: number, asc: boolean): boolean {
    const sheet = this.sheet
    // 选区包含整列 / 整行时，按实际有内容的范围裁剪
    const used = sheet.usedBounds()
    const r1 = Math.max(0, Math.min(range.r1, used.maxRow))
    const r2 = Math.max(0, Math.min(range.r2, used.maxRow))
    const c1 = Math.max(0, Math.min(range.c1, used.maxCol))
    const c2 = Math.max(0, Math.min(range.c2, used.maxCol))
    let effective: Range = { r1, c1, r2, c2 }
    let rowCount = effective.r2 - effective.r1 + 1
    if (rowCount > 100_000) return false
    if (rowCount <= 1) return true
    const sortCol = byCol < c1 || byCol > c2 ? c1 : byCol
    // 整列 / 整行选择：自动跳过顶部空行、标题行与表头，避免把表头排进数据里
    const fullSpanRows = range.r1 === 0 && range.r2 >= MAX_ROWS - 1
    if (fullSpanRows) {
      let start = effective.r1
      while (start <= effective.r2 && !sheet.get(start, sortCol)) start++
      if (start <= effective.r2) effective = { ...effective, r1: start }
      for (let step = 0; step < 3; step++) {
        const first = sheet.get(effective.r1, sortCol)
        if (!first || first.f !== undefined || typeof first.v !== 'string') break
        const style = this.workbook.styles.get(first.s)
        let numeric = 0
        const end = Math.min(effective.r2, effective.r1 + 20)
        for (let r = effective.r1 + 1; r <= end; r++) {
          const value = this.computedValue(sheet, r, sortCol, sheet.get(r, sortCol) ?? undefined)
          if (typeof value === 'number') numeric++
        }
        if (numeric >= 2 || style.bold || style.bg) {
          effective = { ...effective, r1: effective.r1 + 1 }
          continue
        }
        break
      }
      rowCount = effective.r2 - effective.r1 + 1
      if (rowCount <= 1) return true
    }
    if (sheet.filterRange) this.clearFilter()
    range = effective
    const rows: Array<{ cells: Array<Cell | null>; value: number | string | boolean | null }> = []
    for (let r = range.r1; r <= range.r2; r++) {
      const cells: Array<Cell | null> = []
      for (let c = range.c1; c <= range.c2; c++) cells.push(cloneCell(sheet.get(r, c)))
      let value = this.computedValue(sheet, r, sortCol, sheet.get(r, sortCol) ?? undefined)
      rows.push({ cells, value })
    }
    rows.sort((a, b) => {
      const av = a.value
      const bv = b.value
      const aEmpty = av === null || av === undefined || av === ''
      const bEmpty = bv === null || bv === undefined || bv === ''
      if (aEmpty && bEmpty) return 0
      if (aEmpty) return 1
      if (bEmpty) return -1
      let cmp: number
      if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv
      else if (typeof av === 'number') cmp = -1
      else if (typeof bv === 'number') cmp = 1
      else cmp = String(av).localeCompare(String(bv), 'zh-CN', { numeric: true })
      return asc ? cmp : -cmp
    })
    const edits: CellEdit[] = []
    for (let i = 0; i < rows.length; i++) {
      const r = range.r1 + i
      for (let j = 0; j < rows[i].cells.length; j++) {
        const c = range.c1 + j
        const before = cloneCell(sheet.get(r, c))
        const after = rows[i].cells[j]
        if (!sameCell(before, after)) edits.push({ sheet, r, c, before, after })
      }
    }
    if (!edits.length) return true
    this.applyEdits(asc ? '升序排序' : '降序排序', edits)
    return true
  }

  // ------------------------------------------------------------------ 筛选

  /** 设置自动筛选区域（包含表头行） */
  setFilter(range: Range): void {
    const sheet = this.sheet
    const normalized = normRange(range.r1, range.c1, range.r2, range.c2)
    sheet.filterRange = normalized
    sheet.filterConditions.clear()
    sheet.rowAxis.clearHidden()
    sheet.reapplyManualHidden()
    this.bump()
  }

  clearFilter(): void {
    this.sheet.clearFilter()
    this.bump()
  }

  setFilterCondition(col: number, values: Set<string> | null): void {
    const sheet = this.sheet
    if (!values) sheet.filterConditions.delete(col)
    else sheet.filterConditions.set(col, values)
    this.applyFilters()
  }

  /** 手动隐藏 / 取消隐藏行（筛选隐藏单独维护） */
  setRowsHidden(rows: readonly number[], hidden: boolean): void {
    const sheet = this.sheet
    const changed: Array<{ r: number; before: boolean }> = []
    for (const r of rows) {
      if (!Number.isInteger(r) || r < 0 || r >= MAX_ROWS) continue
      const before = sheet.rowAxis.isHidden(r)
      if (before === hidden) continue
      changed.push({ r, before })
    }
    if (!changed.length) return
    const apply = (useBefore: boolean) => {
      for (const item of changed) {
        sheet.setManualRowHidden(item.r, useBefore ? item.before : hidden)
      }
    }
    apply(false)
    this.history.push({
      label: hidden ? '隐藏行' : '取消隐藏行',
      undo: () => {
        apply(true)
        this.documentChanged()
        this.bump()
      },
      redo: () => {
        apply(false)
        this.documentChanged()
        this.bump()
      },
    })
    this.documentChanged()
    this.bump()
  }

  /** 手动隐藏 / 取消隐藏列（筛选隐藏单独维护） */
  setColsHidden(cols: readonly number[], hidden: boolean): void {
    const sheet = this.sheet
    const changed: Array<{ c: number; before: boolean }> = []
    for (const c of cols) {
      if (!Number.isInteger(c) || c < 0 || c >= MAX_COLS) continue
      const before = sheet.colAxis.isHidden(c)
      if (before === hidden) continue
      changed.push({ c, before })
    }
    if (!changed.length) return
    const apply = (useBefore: boolean) => {
      for (const item of changed) {
        sheet.setManualColHidden(item.c, useBefore ? item.before : hidden)
      }
    }
    apply(false)
    this.history.push({
      label: hidden ? '隐藏列' : '取消隐藏列',
      undo: () => {
        apply(true)
        this.documentChanged()
        this.bump()
      },
      redo: () => {
        apply(false)
        this.documentChanged()
        this.bump()
      },
    })
    this.documentChanged()
    this.bump()
  }

  /** 根据筛选条件隐藏 / 显示数据行 */
  applyFilters(): void {
    const sheet = this.sheet
    const filter = sheet.filterRange
    sheet.rowAxis.clearHidden()
    if (!filter) {
      sheet.reapplyManualHidden()
      this.bump()
      return
    }
    if (sheet.filterConditions.size) {
      for (let r = filter.r1 + 1; r <= filter.r2; r++) {
        for (const [col, values] of sheet.filterConditions) {
          if (col < filter.c1 || col > filter.c2) continue
          const text = this.displayText(sheet, r, col)
          if (!values.has(text)) {
            sheet.rowAxis.setHidden(r, true)
            break
          }
        }
      }
    }
    sheet.reapplyManualHidden()
    this.bump()
  }

  // ------------------------------------------------------------------ 撤销 / 重做

  undo(): void {
    this.history.undo()
    this.bump()
  }

  redo(): void {
    this.history.redo()
    this.bump()
  }

  // ------------------------------------------------------------------ 工作簿

  setActiveSheet(id: string): void {
    if (!this.workbook.sheetById(id)) return
    this.activeSheetId = id
    this.selection = {
      ranges: [singleCellRange(0, 0)],
      active: { r: 0, c: 0 },
      anchor: { r: 0, c: 0 },
    }
    this.bump()
  }

  addSheet(): Sheet {
    const sheet = this.workbook.addSheet()
    this.engine.registerSheet(sheet)
    this.activeSheetId = sheet.id
    this.selection = {
      ranges: [singleCellRange(0, 0)],
      active: { r: 0, c: 0 },
      anchor: { r: 0, c: 0 },
    }
    this.documentChanged()
    this.bump()
    return sheet
  }

  /** 把另一个工作簿中的工作表追加到当前工作簿末尾 */
  appendWorkbook(source: Workbook, sheetIds: string[]): Sheet[] {
    const added = appendSheets(this.workbook, source, sheetIds)
    if (!added.length) return added
    for (const sheet of added) this.engine.registerSheet(sheet)
    if (this.engine.isRemote) {
      this.engine.syncSheet(added[0])
    } else {
      // 小规模公式直接算完，保持与旧行为一致；超大表跳过自动计算
      const formulaCount = added.reduce((total, sheet) => total + sheet.formulaCount, 0)
      if (formulaCount <= 5000 && added.some((sheet) => this.engine.sheetHasFormula(sheet))) {
        for (const sheet of added) {
          if (this.isFormulaSyncDeferred(sheet)) this.engine.markDirty(sheet)
          else this.engine.syncSheet(sheet)
        }
      }
    }
    this.documentChanged()
    this.bump()
    return added
  }

  // ------------------------------------------------------------------ 关联字段

  addLink(a: LinkSide, b: LinkSide): SheetLink {
    const link: SheetLink = { id: nextLinkId(), a: { ...a }, b: { ...b } }
    this.workbook.links.push(link)
    this.documentChanged()
    this.bump()
    return link
  }

  removeLink(id: string): boolean {
    const before = this.workbook.links.length
    this.workbook.links = this.workbook.links.filter((link) => link.id !== id)
    if (this.workbook.links.length === before) return false
    this.documentChanged()
    this.bump()
    return true
  }

  private inLinkSide(side: LinkSide, sheetId: string, r: number, c: number): boolean {
    return side.sheetId === sheetId && side.col === c && r >= side.r1 && r <= side.r2
  }

  /** 当前单元格是否位于任意关联字段内（用于光标与提示） */
  hasLinkAt(sheetId: string, r: number, c: number): boolean {
    return this.workbook.links.some(
      (link) => this.inLinkSide(link.a, sheetId, r, c) || this.inLinkSide(link.b, sheetId, r, c),
    )
  }

  /** 按显示值查找当前单元格的关联目标；同一字段关联到多张表时返回多条 */
  lookupLinks(sheetId: string, r: number, c: number): LinkMatch[] {
    const sheet = this.getSheet(sheetId)
    if (!sheet) return []
    const key = this.displayText(sheet, r, c).trim()
    if (!key) return []
    const out: LinkMatch[] = []
    for (const link of this.workbook.links) {
      const other = this.inLinkSide(link.a, sheetId, r, c)
        ? link.b
        : this.inLinkSide(link.b, sheetId, r, c)
          ? link.a
          : null
      if (!other) continue
      const cells = this.linkSideIndex(other).get(key)
      if (cells?.length) {
        out.push({
          linkId: link.id,
          targetSheetId: other.sheetId,
          targetCol: other.col,
          cells,
        })
      }
    }
    return out
  }

  private linkSideIndex(side: LinkSide): Map<string, Pos[]> {
    const cacheKey = `${side.sheetId}:${side.col}:${side.r1}:${side.r2}`
    const cached = this.linkCache.get(cacheKey)
    if (cached && cached.seq === this.docSeq) return cached.map
    const map = new Map<string, Pos[]>()
    const sheet = this.getSheet(side.sheetId)
    if (sheet) {
      const start = Math.max(0, side.r1)
      const end = Math.min(side.r2, MAX_ROWS - 1)
      for (let r = start; r <= end; r++) {
        const text = this.displayText(sheet, r, side.col).trim()
        if (!text) continue
        const list = map.get(text)
        if (list) list.push({ r, c: side.col })
        else map.set(text, [{ r, c: side.col }])
      }
    }
    this.linkCache.set(cacheKey, { seq: this.docSeq, map })
    return map
  }

  restoreSelection(selection: Selection): void {
    this.selection = {
      ranges: selection.ranges.map((range) => ({ ...range })),
      active: { ...selection.active },
      anchor: { ...selection.anchor },
    }
    this.bump()
  }

  removeSheet(id: string): boolean {
    const sheet = this.workbook.sheetById(id)
    if (!sheet) return false
    const removed = this.workbook.removeSheet(id)
    if (!removed) return false
    this.engine.unregisterSheet(sheet)
    if (this.activeSheetId === id) {
      this.activeSheetId = this.workbook.sheets[0].id
      this.selection = {
        ranges: [singleCellRange(0, 0)],
        active: { r: 0, c: 0 },
        anchor: { r: 0, c: 0 },
      }
    }
    this.documentChanged()
    this.bump()
    return true
  }

  renameSheet(id: string, name: string): void {
    const sheet = this.workbook.sheetById(id)
    if (!sheet) return
    const next = this.workbook.uniqueSheetName(name, id)
    if (next === sheet.name) return
    const before = sheet.name
    sheet.name = next
    this.engine.renameSheet(sheet, next)
    this.history.push({
      label: '重命名工作表',
      undo: () => {
        sheet.name = before
        this.engine.renameSheet(sheet, before)
        this.bump()
      },
      redo: () => {
        sheet.name = next
        this.engine.renameSheet(sheet, next)
        this.bump()
      },
    })
    this.bump()
  }

  moveSheet(from: number, to: number): void {
    if (from === to) return
    const sheets = this.workbook.sheets
    if (from < 0 || from >= sheets.length) return
    const [sheet] = sheets.splice(from, 1)
    sheets.splice(clamp(to, 0, sheets.length), 0, sheet)
    this.documentChanged()
    this.bump()
  }

  setSheetColor(id: string, color: string | undefined): void {
    const sheet = this.workbook.sheetById(id)
    if (!sheet) return
    sheet.color = color
    this.documentChanged()
    this.bump()
  }

  reset(workbook: Workbook, activeSheetId?: string): void {
    this.engine.destroy()
    this.engine = createFormulaEngine(workbook, () => this.bump())
    this.workbook = workbook
    for (const sheet of workbook.sheets) this.engine.registerSheet(sheet)
    this.activeSheetId = workbook.sheetById(activeSheetId ?? '')?.id ?? workbook.sheets[0].id
    this.selection = {
      ranges: [singleCellRange(0, 0)],
      active: { r: 0, c: 0 },
      anchor: { r: 0, c: 0 },
    }
    this.history.clear()
    this.clipboard = null
    this.cutRange = null
    this.documentChanged()
    this.bump()
  }

  /** 载入后确保含公式的表完成一次计算（只同步公式表及其静态引用的表） */
  syncAllFormulas(): void {
    if (this.engine.isRemote) {
      this.engine.syncSheet(this.sheet)
      return
    }
    const candidates = this.formulaSyncSheets()
    if (!candidates.length) return
    const sheets = candidates.filter((sheet) => !this.isFormulaSyncDeferred(sheet))
    const deferred = candidates.filter((sheet) => this.isFormulaSyncDeferred(sheet))
    if (deferred.length) {
      perfLog('formula.syncAll: deferred', {
        sheets: deferred.map((sheet) => ({
          name: sheet.name,
          cells: sheet.cells.size,
          formulas: sheet.formulaCount,
        })),
      })
    }
    if (!sheets.length) return
    for (const sheet of sheets) this.engine.syncSheet(sheet)
    this.bump()
  }

  /** 工作簿里的公式总数（用于决定导入后是否需要分块同步） */
  totalFormulaCount(): number {
    let total = 0
    for (const sheet of this.workbook.sheets) total += sheet.formulaCount
    return total
  }

  /**
   * 分块同步全部公式表：写入按区块进行，块间让出主线程，
   * 避免大工作簿导入后一次性冻结主线程。
   * 同步期间公式单元格显示文件里的缓存结果；文档发生改动会中止同步，
   * 之后由常规编辑路径的 ensureAllSynced 整表兜底。
   */
  async syncAllFormulasAsync(
    yieldToMain: () => Promise<void> = () =>
      new Promise<void>((resolve) => setTimeout(resolve, 0)),
  ): Promise<void> {
    if (this.engine.isRemote) {
      this.engine.syncSheet(this.sheet)
      return
    }
    const syncStart = perfNow()
    const candidates = this.formulaSyncSheets()
    if (!candidates.length) return
    const sheets = candidates.filter((sheet) => !this.isFormulaSyncDeferred(sheet))
    const deferred = candidates.filter((sheet) => this.isFormulaSyncDeferred(sheet))
    if (deferred.length) {
      perfLog('formula.background: deferred', {
        sheets: deferred.map((sheet) => ({
          name: sheet.name,
          cells: sheet.cells.size,
          formulas: sheet.formulaCount,
        })),
        active: this.sheet.name,
      })
    }
    if (!sheets.length) return
    perfLog('formula.background: start', {
      sheets: sheets.map((sheet) => ({
        name: sheet.name,
        cells: sheet.cells.size,
        formulas: sheet.formulaCount,
      })),
      active: this.sheet.name,
    })
    const engine = this.engine
    const seq = this.docSeq
    const cancelled = () => this.engine !== engine || this.docSeq !== seq
    for (const sheet of sheets) {
      if (cancelled()) {
        perfLog('formula.background: cancelled', { before: sheet.name })
        return
      }
      const sheetStart = perfNow()
      const done = await engine.syncSheetChunked(sheet, { yieldToMain, isCancelled: cancelled })
      perfLogDuration('formula.background: sheet', sheetStart, {
        sheet: sheet.name,
        done,
        active: this.sheet.name,
      })
      if (!done) return
    }
    perfLogDuration('formula.background: done', syncStart, { active: this.sheet.name })
    this.bump()
  }

  /**
   * 找出需要进入公式引擎的工作表：
   * - 含公式的表；
   * - 被公式跨表引用的表（如 `=数据!A1`、`='数据 2'!A1`）；
   * - 出现 INDIRECT 等动态引用时无法静态判断，保守地同步全部表。
   */
  private formulaSyncSheets(): Sheet[] {
    const sheets = this.workbook.sheets
    const formulaSheets = sheets.filter((sheet) => sheet.formulaCount > 0)
    if (!formulaSheets.length) return []
    if (formulaSheets.length === sheets.length) return formulaSheets

    const needles = sheets.map((sheet) => {
      const lower = sheet.name.toLowerCase()
      return {
        sheet,
        plain: lower + '!',
        quoted: "'" + lower.replace(/'/g, "''") + "'!",
      }
    })
    const referenced = new Set<Sheet>()
    for (const sheet of formulaSheets) {
      for (const cell of sheet.cells.values()) {
        const formula = cell.f
        if (formula === undefined) continue
        if (!formula.includes('!') && !formula.toLowerCase().includes('indirect(')) continue
        const lower = formula.toLowerCase()
        if (lower.includes('indirect(')) return sheets
        for (const needle of needles) {
          if (needle.sheet === sheet) continue
          if (lower.includes(needle.plain) || lower.includes(needle.quoted)) {
            referenced.add(needle.sheet)
          }
        }
      }
    }
    const needed = new Set<Sheet>(formulaSheets)
    for (const sheet of referenced) needed.add(sheet)
    return sheets.filter((sheet) => needed.has(sheet))
  }

  // ------------------------------------------------------------------ 查找

  findMatches(query: string, options: { caseSensitive?: boolean; wholeCell?: boolean } = {}): Array<{ sheetId: string; r: number; c: number }> {
    const out: Array<{ sheetId: string; r: number; c: number }> = []
    if (!query) return out
    const needle = options.caseSensitive ? query : query.toLowerCase()
    // 查找只针对当前工作表
    const sheet = this.sheet
    for (const [k, cell] of sheet.cells) {
      const text = this.displayTextOf(sheet, keyRowSafe(k), keyCol(k), cell)
      if (!text) continue
      const hay = options.caseSensitive ? text : text.toLowerCase()
      const hit = options.wholeCell ? hay === needle : hay.includes(needle)
      if (hit) out.push({ sheetId: sheet.id, r: keyRowSafe(k), c: keyCol(k) })
    }
    return out
  }

  labelOf(range: Range): string {
    if (range.r1 === range.r2 && range.c1 === range.c2) return cellLabel(range.r1, range.c1)
    return `${cellLabel(range.r1, range.c1)}:${cellLabel(range.r2, range.c2)}`
  }
}

function keyRowSafe(k: number): number {
  return Math.floor(k / MAX_COLS)
}
