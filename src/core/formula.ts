import { DetailedCellError, HyperFormula } from 'hyperformula'
import type { RawCellContent } from 'hyperformula'
import type { Cell, CellValue } from '../core/types'
import { MAX_COLS, MAX_ROWS } from '../core/types'
import type { Sheet } from './sheet'
import { buildFormulaFunctions } from './formulaSuggest'
import type { FormulaFunction } from './formulaSuggest'
import { perfLog, perfLogDuration, perfLogIfSlow, perfNow } from './perfLog'

export interface ComputedCell {
  value: CellValue
  error: string | null
}

const EMPTY_COMPUTED: ComputedCell = { value: null, error: null }

export interface FormulaCellEntry {
  r: number
  c: number
  cell: Cell | null
}

/**
 * 外部工作簿引用，例如 `[1]Item!A1` 或 `[Book.xlsx]Sheet!A1`。
 * HyperFormula 不支持跨工作簿链接，这类公式保留 xlsx 缓存值，不参与重算。
 */
export function hasExternalFormulaRef(formula: string): boolean {
  return /(?:'[^']*\[[^\]]+\][^']*'|\[[^\]]+\][^!'"<>]*?)!/.test(formula)
}

/**
 * 公式引擎接口。
 * 普通工作簿使用主线程的 HyperFormula；超大工作簿使用 Worker 实现，
 * 两者对 EditorModel 暴露相同的同步接口，计算结果的更新是异步的。
 */
export interface FormulaEngineApi {
  readonly isRemote: boolean
  readonly isCalculating: boolean
  functions(): FormulaFunction[]
  hasSheet(sheet: Sheet): boolean
  registerSheet(sheet: Sheet): void
  unregisterSheet(sheet: Sheet): void
  markDirty(sheet: Sheet): void
  isDirty(sheet: Sheet): boolean
  setCells(sheet: Sheet, entries: FormulaCellEntry[]): void
  syncSheet(sheet: Sheet): void
  syncSheetChunked(
    sheet: Sheet,
    options: { yieldToMain: () => Promise<void>; isCancelled?: () => boolean },
  ): Promise<boolean>
  ensureSynced(sheet: Sheet): void
  sheetHasFormula(sheet: Sheet): boolean
  getComputed(sheet: Sheet, r: number, c: number, cell: Cell | undefined): ComputedCell
  renameSheet(sheet: Sheet, name: string): void
  destroy(): void
}

/**
 * HyperFormula 适配层。
 *
 * 双数据源策略：
 * - 字面值直接存在 Sheet 里，渲染时无需访问公式引擎。
 * - 公式单元格的计算结果由 HyperFormula 提供，带缓存，任意修改后失效。
 * - 大表批量导入 / 压测时先标记 dirty，避免一次性装载百万单元格；
 *   真正需要公式时（或空闲时）再整体同步。
 */
export class FormulaEngine implements FormulaEngineApi {
  readonly hf: HyperFormula
  readonly isRemote = false
  readonly isCalculating = false
  private sheetIds = new Map<string, number>()
  private dirty = new Set<string>()
  private cache = new Map<number, ComputedCell>()
  private cacheSheet = -1
  private functionList: FormulaFunction[] | null = null

  constructor() {
    this.hf = HyperFormula.buildEmpty({
      licenseKey: 'gpl-v3',
      maxRows: MAX_ROWS,
      maxColumns: MAX_COLS,
      precisionRounding: 10,
      smartRounding: true,
    })
  }

  /** 函数补全列表（首次使用时构建并缓存） */
  functions(): FormulaFunction[] {
    if (!this.functionList) this.functionList = buildFormulaFunctions(this.hf)
    return this.functionList
  }

  hasSheet(sheet: Sheet): boolean {
    return this.sheetIds.has(sheet.id)
  }

  registerSheet(sheet: Sheet): void {
    if (this.sheetIds.has(sheet.id)) return
    let name = sheet.name
    let i = 2
    while (this.hf.doesSheetExist(name)) {
      name = `${sheet.name} ${i++}`
    }
    this.hf.addSheet(name)
    const id = this.hf.getSheetId(name)
    if (id === undefined) return
    this.sheetIds.set(sheet.id, id)
    this.dirty.add(sheet.id)
  }

  unregisterSheet(sheet: Sheet): void {
    const id = this.sheetIds.get(sheet.id)
    if (id === undefined) return
    this.sheetIds.delete(sheet.id)
    this.dirty.delete(sheet.id)
    try {
      this.hf.removeSheet(id)
    } catch {
      // 忽略：其他公式可能引用被删表，HF 内部标记为 #REF!
    }
    this.clearCache()
  }

  renameSheet(sheet: Sheet, newName: string): void {
    const id = this.sheetIds.get(sheet.id)
    if (id === undefined) return
    try {
      this.hf.renameSheet(id, newName)
    } catch {
      // 名称冲突时忽略，重算时仍使用旧名映射
    }
    this.clearCache()
  }

  private hfId(sheet: Sheet): number | null {
    return this.sheetIds.get(sheet.id) ?? null
  }

  clearCache(): void {
    this.cache.clear()
    this.cacheSheet = -1
  }

  markDirty(sheet: Sheet): void {
    this.dirty.add(sheet.id)
    this.clearCache()
  }

  isDirty(sheet: Sheet): boolean {
    return this.dirty.has(sheet.id)
  }

  private content(cell: Cell | null | undefined): RawCellContent {
    if (!cell) return null
    if (cell.f !== undefined) {
      // 外部工作簿链接无法在 HF 中求值，退回文件缓存值，避免 #ERROR!
      if (hasExternalFormulaRef(cell.f)) return cell.v ?? null
      return '=' + cell.f
    }
    return cell.v ?? null
  }

  /** 单格同步（常规编辑路径） */
  setCell(sheet: Sheet, r: number, c: number, cell: Cell | null): void {
    if (this.dirty.has(sheet.id)) {
      this.clearCache()
      return
    }
    const id = this.hfId(sheet)
    if (id === null) return
    try {
      this.hf.setCellContents({ sheet: id, row: r, col: c }, [[this.content(cell)]])
    } catch {
      // 忽略单格写入失败（如超出行列上限）
    }
    this.clearCache()
  }

  /** 批量写入若干单元格（一次重算） */
  setCells(sheet: Sheet, entries: Array<{ r: number; c: number; cell: Cell | null }>): void {
    if (this.dirty.has(sheet.id)) {
      this.clearCache()
      return
    }
    const id = this.hfId(sheet)
    if (id === null) return
    try {
      this.hf.batch(() => {
        for (const e of entries) {
          this.hf.setCellContents({ sheet: id, row: e.r, col: e.c }, [[this.content(e.cell)]])
        }
      })
    } catch {
      this.syncSheet(sheet)
    }
    this.clearCache()
  }

  /** 批量同步：一次性重建整张表内容 */
  syncSheet(sheet: Sheet): void {
    const syncStart = perfNow()
    this.registerSheet(sheet)
    const id = this.hfId(sheet)
    if (id === null) return
    const { maxRow, maxCol } = sheet.usedBounds()
    const rows = Math.max(1, maxRow + 1)
    const cols = Math.max(1, maxCol + 1)
    try {
      if (rows * cols > 4_000_000) {
        // 超大稀疏表：先清空，再只写非空单元格
        this.hf.setSheetContent(id, [])
        const entries = [...sheet.cells.entries()]
        this.hf.batch(() => {
          for (const [k, cell] of entries) {
            const r = Math.floor(k / MAX_COLS)
            const c = k % MAX_COLS
            this.hf.setCellContents({ sheet: id, row: r, col: c }, [[this.content(cell)]])
          }
        })
      } else {
        const matrix: RawCellContent[][] = new Array(rows)
        for (let r = 0; r < rows; r++) matrix[r] = new Array(cols).fill(null)
        for (const [k, cell] of sheet.cells) {
          const r = Math.floor(k / MAX_COLS)
          const c = k % MAX_COLS
          if (r < rows && c < cols) matrix[r][c] = this.content(cell)
        }
        this.hf.setSheetContent(id, matrix)
      }
    } catch (err) {
      console.warn('[formula] syncSheet failed', err)
    }
    this.dirty.delete(sheet.id)
    this.clearCache()
    perfLogIfSlow('formula.syncSheet', syncStart, 20, {
      sheet: sheet.name,
      cells: sheet.cells.size,
      rows,
      cols,
      formulas: sheet.formulaCount,
    })
  }

  /**
   * 分块同步：按行区块写入，每块写完立即重算，块间让出主线程。
   * 用于导入大工作簿——单个区块只占几十毫秒，避免一次 1 秒以上的冻结。
   * 返回 true 表示已完整同步；false 表示被取消（表仍处于 dirty 状态，
   * 下次 ensureAllSynced 会整表同步兜底）。
   */
  async syncSheetChunked(
    sheet: Sheet,
    options: { yieldToMain: () => Promise<void>; isCancelled?: () => boolean },
  ): Promise<boolean> {
    const syncStart = perfNow()
    this.registerSheet(sheet)
    const id = this.hfId(sheet)
    if (id === null) return true
    if (!this.dirty.has(sheet.id)) return true
    const { maxRow, maxCol } = sheet.usedBounds()
    const rows = Math.max(1, maxRow + 1)
    const cols = Math.max(1, maxCol + 1)
    // 每块约 6000 个单元格（实测约 50–60ms），列多时自动减少行数
    const rowsPerBlock = Math.max(1, Math.min(1000, Math.floor(6000 / cols)))
    perfLog('formula.syncChunked: start', {
      sheet: sheet.name,
      rows,
      cols,
      cells: sheet.cells.size,
      formulas: sheet.formulaCount,
      rowsPerBlock,
    })
    let blocks = 0
    let maxBlockMs = 0
    try {
      for (let start = 0; start < rows; start += rowsPerBlock) {
        const end = Math.min(start + rowsPerBlock, rows)
        const matrix: RawCellContent[][] = new Array(end - start)
        for (let r = start; r < end; r++) {
          const row: RawCellContent[] = new Array(cols).fill(null)
          for (let c = 0; c < cols; c++) {
            const cell = sheet.get(r, c)
            if (cell) row[c] = this.content(cell)
          }
          matrix[r - start] = row
        }
        const blockStart = perfNow()
        this.hf.setCellContents({ sheet: id, row: start, col: 0 }, matrix)
        const blockMs = perfNow() - blockStart
        blocks += 1
        if (blockMs > maxBlockMs) maxBlockMs = blockMs
        if (blockMs >= 30) {
          perfLog('formula.syncChunked: block', {
            sheet: sheet.name,
            rowStart: start,
            rowEnd: end - 1,
            cells: (end - start) * cols,
            ms: Math.round(blockMs * 10) / 10,
            formulas: sheet.formulaCount,
          })
        }
        // 同步过程中若表格已被整表同步（dirty 被清除）或被取消，立即停止
        if (!this.dirty.has(sheet.id) || options.isCancelled?.()) {
          perfLog('formula.syncChunked: cancelled', {
            sheet: sheet.name,
            afterBlocks: blocks,
            maxBlockMs: Math.round(maxBlockMs * 10) / 10,
            ms: Math.round((perfNow() - syncStart) * 10) / 10,
          })
          return false
        }
        await options.yieldToMain()
        if (!this.dirty.has(sheet.id) || options.isCancelled?.()) {
          perfLog('formula.syncChunked: cancelled', {
            sheet: sheet.name,
            afterBlocks: blocks,
            maxBlockMs: Math.round(maxBlockMs * 10) / 10,
            ms: Math.round((perfNow() - syncStart) * 10) / 10,
          })
          return false
        }
      }
    } catch (err) {
      console.warn('[formula] syncSheetChunked failed，退回整表同步', err)
      this.syncSheet(sheet)
      return true
    }
    this.dirty.delete(sheet.id)
    this.clearCache()
    perfLogDuration('formula.syncChunked: done', syncStart, {
      sheet: sheet.name,
      rows,
      cols,
      blocks,
      maxBlockMs: Math.round(maxBlockMs * 10) / 10,
      cells: sheet.cells.size,
      formulas: sheet.formulaCount,
    })
    return true
  }

  /** 确保某张表已经进入公式引擎（进入公式前调用） */
  ensureSynced(sheet: Sheet): void {
    if (this.dirty.has(sheet.id) || !this.sheetIds.has(sheet.id)) this.syncSheet(sheet)
  }

  /** 是否存在任何公式（用于决定是否值得同步大表） */
  sheetHasFormula(sheet: Sheet): boolean {
    for (const cell of sheet.cells.values()) {
      if (cell.f !== undefined) return true
    }
    return false
  }

  getComputed(sheet: Sheet, r: number, c: number, cell: Cell | undefined): ComputedCell {
    if (!cell) return EMPTY_COMPUTED
    if (cell.f === undefined) {
      return { value: (cell.v ?? null) as CellValue, error: null }
    }
    // 公式引擎还没同步（如刚导入大文件、后台分块同步中）：
    // 先用文件里的缓存结果占位，避免公式列整列空白
    if (this.dirty.has(sheet.id)) {
      return { value: (cell.v ?? null) as CellValue, error: null }
    }
    const id = this.hfId(sheet)
    if (id === null) return EMPTY_COMPUTED

    if (this.cacheSheet !== id) {
      this.cache.clear()
      this.cacheSheet = id
    }
    const k = r * MAX_COLS + c
    const hit = this.cache.get(k)
    if (hit) return hit

    let result: ComputedCell = EMPTY_COMPUTED
    try {
      const raw = this.hf.getCellValue({ sheet: id, row: r, col: c })
      if (raw instanceof DetailedCellError) {
        result = { value: null, error: raw.value }
      } else if (typeof raw === 'object' && raw !== null && 'value' in raw && 'type' in raw) {
        const err = raw as unknown as { value: string; type: string }
        result = err.type === 'ERROR' ? { value: null, error: err.value } : EMPTY_COMPUTED
      } else {
        result = { value: raw as CellValue, error: null }
      }
    } catch {
      result = { value: null, error: '#ERROR!' }
    }
    this.cache.set(k, result)
    return result
  }

  /** 依赖该表的其他表（用于跨表重算提示），当前实现依赖 HF 自动重算 */
  destroy(): void {
    this.hf.destroy()
  }
}
