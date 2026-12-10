import { Axis } from './axis'
import {
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
  MAX_COLS,
  MAX_ROWS,
  MIN_COL_WIDTH,
  MIN_ROW_HEIGHT,
  key,
  keyCol,
  keyRow,
  normRange,
  rangeContains,
} from './types'
import type { Cell, Range, UsedBounds } from './types'
import { cellInput } from './format'
import { perfLogIfSlow, perfNow } from './perfLog'

/** 一个工作表：稀疏单元格 + 合并区 + 行高列宽 + 冻结 */
export class Sheet {
  readonly id: string
  name: string
  color?: string
  cells = new Map<number, Cell>()
  merges: Range[] = []
  freezeRows = 0
  freezeCols = 0
  /** 自动筛选区域（第一行为表头） */
  filterRange: Range | null = null
  /** 每列已选中的值（显示值），不存在的列视为全选 */
  filterConditions = new Map<number, Set<string>>()
  rowAxis = new Axis(MAX_ROWS, DEFAULT_ROW_HEIGHT, MIN_ROW_HEIGHT)
  colAxis = new Axis(MAX_COLS, DEFAULT_COL_WIDTH, MIN_COL_WIDTH)
  /** 用户手动隐藏 / 从文件导入的隐藏行、列（筛选产生的临时隐藏不在这里） */
  manualHiddenRows = new Set<number>()
  manualHiddenCols = new Set<number>()

  private mergeIndex = new Map<number, Range>()
  private maxRow = -1
  private maxCol = -1
  private boundsDirty = false
  private formulaTotal = 0

  constructor(id: string, name: string) {
    this.id = id
    this.name = name
  }

  get formulaCount(): number {
    return this.formulaTotal
  }

  clearFilter(): void {
    this.filterRange = null
    this.filterConditions.clear()
    this.rowAxis.clearHidden()
    this.reapplyManualHidden()
  }

  /** 手动 / 导入的隐藏状态；与筛选隐藏分开维护 */
  setManualRowHidden(index: number, hidden: boolean): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.rowAxis.count) return
    if (hidden) this.manualHiddenRows.add(index)
    else this.manualHiddenRows.delete(index)
    this.rowAxis.setHidden(index, hidden)
  }

  setManualColHidden(index: number, hidden: boolean): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.colAxis.count) return
    if (hidden) this.manualHiddenCols.add(index)
    else this.manualHiddenCols.delete(index)
    this.colAxis.setHidden(index, hidden)
  }

  /** 筛选会先清空全部隐藏，再重新隐藏命中行；最后恢复手动隐藏 */
  reapplyManualHidden(): void {
    for (const r of this.manualHiddenRows) this.rowAxis.setHidden(r, true)
    for (const c of this.manualHiddenCols) this.colAxis.setHidden(c, true)
  }

  get(r: number, c: number): Cell | undefined {
    return this.cells.get(key(r, c))
  }

  has(r: number, c: number): boolean {
    return this.cells.has(key(r, c))
  }

  /** 写入原始单元格；cell 为 null 时删除。返回是否发生变化 */
  setRaw(r: number, c: number, cell: Cell | null): boolean {
    const k = key(r, c)
    const prev = this.cells.get(k)
    if (!cell) {
      if (!prev) return false
      this.cells.delete(k)
      if (prev.f !== undefined) this.formulaTotal = Math.max(0, this.formulaTotal - 1)
      if (r === this.maxRow || c === this.maxCol) this.boundsDirty = true
      return true
    }
    if (prev && prev.v === cell.v && prev.f === cell.f && prev.s === cell.s) return false
    const hadFormula = prev?.f !== undefined
    const hasFormula = cell.f !== undefined
    if (hadFormula !== hasFormula) this.formulaTotal += hasFormula ? 1 : -1
    this.cells.set(k, cell)
    if (r > this.maxRow) this.maxRow = r
    if (c > this.maxCol) this.maxCol = c
    return true
  }

  /** 反序列化专用：批量写入单元格，跳过重复检查与删除逻辑 */
  loadCell(r: number, c: number, cell: Cell): void {
    this.cells.set(key(r, c), cell)
    if (r > this.maxRow) this.maxRow = r
    if (c > this.maxCol) this.maxCol = c
    if (cell.f !== undefined) this.formulaTotal++
  }

  cloneCell(cell: Cell | undefined): Cell | undefined {
    if (!cell) return undefined
    return { v: cell.v, f: cell.f, s: cell.s }
  }

  getInput(r: number, c: number): string {
    return cellInput(this.get(r, c))
  }

  /** 有效区域 */
  usedBounds(): UsedBounds {
    if (this.boundsDirty || (this.cells.size > 0 && (this.maxRow < 0 || this.maxCol < 0))) {
      this.recomputeBounds()
    }
    return {
      rows: this.maxRow + 1,
      cols: this.maxCol + 1,
      maxRow: this.maxRow,
      maxCol: this.maxCol,
    }
  }

  recomputeBounds(): void {
    const start = perfNow()
    let maxRow = -1
    let maxCol = -1
    let formulas = 0
    for (const [k, cell] of this.cells) {
      const r = keyRow(k)
      const c = keyCol(k)
      if (r > maxRow) maxRow = r
      if (c > maxCol) maxCol = c
      if (cell.f !== undefined) formulas++
    }
    this.maxRow = maxRow
    this.maxCol = maxCol
    this.formulaTotal = formulas
    this.boundsDirty = false
    perfLogIfSlow('sheet.recomputeBounds', start, 5, {
      sheet: this.name,
      cells: this.cells.size,
      formulas,
    })
  }

  // ---------------------------------------------------------------- 合并区

  getMergeAt(r: number, c: number): Range | undefined {
    return this.mergeIndex.get(key(r, c))
  }

  /** 添加合并，自动清理相交的旧合并 */
  addMerge(range: Range): void {
    const r = normRange(range.r1, range.c1, range.r2, range.c2)
    if (r.r1 === r.r2 && r.c1 === r.c2) return
    this.merges = this.merges.filter(
      (m) => m.r2 < r.r1 || m.r1 > r.r2 || m.c2 < r.c1 || m.c1 > r.c2,
    )
    this.merges.push(r)
    this.rebuildMergeIndex()
  }

  removeMerge(range: Range): void {
    const r = normRange(range.r1, range.c1, range.r2, range.c2)
    const before = this.merges.length
    this.merges = this.merges.filter(
      (m) => m.r2 < r.r1 || m.r1 > r.r2 || m.c2 < r.c1 || m.c1 > r.c2,
    )
    if (this.merges.length !== before) this.rebuildMergeIndex()
  }

  setMerges(merges: Range[]): void {
    this.merges = merges.map((m) => normRange(m.r1, m.c1, m.r2, m.c2))
    this.rebuildMergeIndex()
  }

  rebuildMergeIndex(): void {
    this.mergeIndex.clear()
    for (const m of this.merges) {
      for (let r = m.r1; r <= m.r2; r++) {
        for (let c = m.c1; c <= m.c2; c++) {
          this.mergeIndex.set(key(r, c), m)
        }
      }
    }
  }

  // ---------------------------------------------------------------- 结构操作

  insertRows(at: number, count: number): void {
    if (count <= 0) return
    const nextCells = new Map<number, Cell>()
    for (const [k, cell] of this.cells) {
      const r = keyRow(k)
      nextCells.set(r >= at ? key(r + count, keyCol(k)) : k, cell)
    }
    this.cells = nextCells
    this.rowAxis = this.cloneAxisShifted(this.rowAxis, at, count, false)
    this.manualHiddenRows = shiftHiddenSet(this.manualHiddenRows, at, count, false)
    this.shiftMerges('row', at, count, false)
    this.boundsDirty = true
  }

  deleteRows(at: number, count: number): Array<{ r: number; c: number; cell: Cell }> {
    if (count <= 0) return []
    const removed: Array<{ r: number; c: number; cell: Cell }> = []
    const nextCells = new Map<number, Cell>()
    for (const [k, cell] of this.cells) {
      const r = keyRow(k)
      const c = keyCol(k)
      if (r < at) nextCells.set(k, cell)
      else if (r >= at + count) nextCells.set(key(r - count, c), cell)
      else removed.push({ r, c, cell })
    }
    this.cells = nextCells
    this.rowAxis = this.cloneAxisShifted(this.rowAxis, at, count, true)
    this.manualHiddenRows = shiftHiddenSet(this.manualHiddenRows, at, count, true)
    this.shiftMerges('row', at, count, true)
    this.boundsDirty = true
    return removed
  }

  insertCols(at: number, count: number): void {
    if (count <= 0) return
    const nextCells = new Map<number, Cell>()
    for (const [k, cell] of this.cells) {
      const c = keyCol(k)
      nextCells.set(c >= at ? key(keyRow(k), c + count) : k, cell)
    }
    this.cells = nextCells
    this.colAxis = this.cloneAxisShifted(this.colAxis, at, count, false)
    this.manualHiddenCols = shiftHiddenSet(this.manualHiddenCols, at, count, false)
    this.shiftMerges('col', at, count, false)
    this.boundsDirty = true
  }

  deleteCols(at: number, count: number): Array<{ r: number; c: number; cell: Cell }> {
    if (count <= 0) return []
    const removed: Array<{ r: number; c: number; cell: Cell }> = []
    const nextCells = new Map<number, Cell>()
    for (const [k, cell] of this.cells) {
      const r = keyRow(k)
      const c = keyCol(k)
      if (c < at) nextCells.set(k, cell)
      else if (c >= at + count) nextCells.set(key(r, c - count), cell)
      else removed.push({ r, c, cell })
    }
    this.cells = nextCells
    this.colAxis = this.cloneAxisShifted(this.colAxis, at, count, true)
    this.manualHiddenCols = shiftHiddenSet(this.manualHiddenCols, at, count, true)
    this.shiftMerges('col', at, count, true)
    this.boundsDirty = true
    return removed
  }

  private cloneAxisShifted(axis: Axis, at: number, count: number, isDelete: boolean): Axis {
    const next = new Axis(axis.count, axis.defaultSize, axis.minSize)
    const entries: Array<[number, number]> = []
    for (const [index, size] of axis.overrides) {
      if (isDelete) {
        if (index < at) entries.push([index, size])
        else if (index >= at + count) entries.push([index - count, size])
      } else {
        entries.push([index >= at ? index + count : index, size])
      }
    }
    next.load(entries)
    for (const index of axis.hiddenIndices()) {
      if (isDelete) {
        if (index < at) next.setHidden(index, true)
        else if (index >= at + count) next.setHidden(index - count, true)
      } else {
        next.setHidden(index >= at ? index + count : index, true)
      }
    }
    return next
  }

  private shiftMerges(axis: 'row' | 'col', at: number, count: number, isDelete: boolean): void {
    if (!this.merges.length) return
    const out: Range[] = []
    for (const m of this.merges) {
      let r1 = m.r1
      let c1 = m.c1
      let r2 = m.r2
      let c2 = m.c2
      if (axis === 'row') {
        if (isDelete) {
          if (r2 < at) {
            // 不变
          } else if (r1 >= at + count) {
            r1 -= count
            r2 -= count
          } else {
            r1 = Math.min(r1, at)
            r2 = r2 >= at + count ? r2 - count : at - 1
          }
        } else {
          if (r1 >= at) {
            r1 += count
            r2 += count
          } else if (r1 < at && r2 >= at) {
            r2 += count
          }
        }
      } else {
        if (isDelete) {
          if (c2 < at) {
            // 不变
          } else if (c1 >= at + count) {
            c1 -= count
            c2 -= count
          } else {
            c1 = Math.min(c1, at)
            c2 = c2 >= at + count ? c2 - count : at - 1
          }
        } else {
          if (c1 >= at) {
            c1 += count
            c2 += count
          } else if (c1 < at && c2 >= at) {
            c2 += count
          }
        }
      }
      if (r1 <= r2 && c1 <= c2 && !(r1 === r2 && c1 === c2)) out.push({ r1, c1, r2, c2 })
    }
    this.merges = out
    this.rebuildMergeIndex()
  }

  // ---------------------------------------------------------------- 查询辅助

  /** 遍历区间内所有非空单元格 */
  forEachInRange(range: Range, cb: (r: number, c: number, cell: Cell) => void): void {
    const { r1, c1, r2, c2 } = range
    for (const [k, cell] of this.cells) {
      const r = keyRow(k)
      if (r < r1 || r > r2) continue
      const c = keyCol(k)
      if (c < c1 || c > c2) continue
      cb(r, c, cell)
    }
  }

  /** 区间内单元格数量（含空） */
  static rangeCellCount(range: Range): number {
    return (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
  }

  /** 是否落在某个合并区内 */
  isMergedCell(r: number, c: number): boolean {
    return this.mergeIndex.has(key(r, c))
  }

  /** 合并区锚点 */
  mergeAnchor(r: number, c: number): { r: number; c: number } {
    const m = this.getMergeAt(r, c)
    return m ? { r: m.r1, c: m.c1 } : { r, c }
  }

  /** 数据末尾行（用于 Ctrl+End / 自动扩展） */
  lastDataRow(): number {
    return this.usedBounds().maxRow
  }

  lastDataCol(): number {
    return this.usedBounds().maxCol
  }

  contains(r: number, c: number): boolean {
    return r >= 0 && c >= 0 && r < MAX_ROWS && c < MAX_COLS
  }
}

export function rangeIntersects(a: Range, b: Range): boolean {
  return !(a.r2 < b.r1 || a.r1 > b.r2 || a.c2 < b.c1 || a.c1 > b.c2)
}

function shiftHiddenSet(
  source: ReadonlySet<number>,
  at: number,
  count: number,
  isDelete: boolean,
): Set<number> {
  const next = new Set<number>()
  for (const index of source) {
    if (isDelete) {
      if (index < at) next.add(index)
      else if (index >= at + count) next.add(index - count)
    } else {
      next.add(index >= at ? index + count : index)
    }
  }
  return next
}

export function clampRangeToSheet(range: Range): Range {
  return {
    r1: Math.max(0, Math.min(MAX_ROWS - 1, range.r1)),
    c1: Math.max(0, Math.min(MAX_COLS - 1, range.c1)),
    r2: Math.max(0, Math.min(MAX_ROWS - 1, range.r2)),
    c2: Math.max(0, Math.min(MAX_COLS - 1, range.c2)),
  }
}

export function rangeIsSingle(range: Range): boolean {
  return range.r1 === range.r2 && range.c1 === range.c2
}

export function rangeContainsCell(range: Range, r: number, c: number): boolean {
  return rangeContains(range, r, c)
}
