import type { Cell, CellValue } from './types'
import { MAX_COLS } from './types'
import type { Sheet } from './sheet'
import type { Workbook } from './workbook'
import type { ComputedCell, FormulaCellEntry, FormulaEngineApi } from './formula'
import { FormulaEngine, hasExternalFormulaRef } from './formula'
import type { FormulaFunction } from './formulaSuggest'
import { createMainThreadYielder } from './schedule'
import { perfLog, perfLogDuration, perfNow } from './perfLog'
import type {
  FormulaCellUpdate,
  FormulaResultPayload,
  FormulaResultSheet,
  FormulaSheetPayload,
  FormulaWorkerRequest,
  FormulaWorkerResponse,
  FormulaWorkbookPayload,
} from './formulaProtocol'
import {
  FORMULA_TAG_BOOLEAN,
  FORMULA_TAG_EMPTY,
  FORMULA_TAG_ERROR,
  FORMULA_TAG_NUMBER,
  FORMULA_TAG_STRING,
  formulaPayloadTransferables,
} from './formulaProtocol'

const EMPTY_COMPUTED: ComputedCell = { value: null, error: null }

export function canUseFormulaWorker(): boolean {
  return typeof window !== 'undefined' && typeof Worker !== 'undefined'
}

function cellContent(cell: Cell | null): FormulaCellUpdate['content'] {
  if (!cell) return null
  if (cell.f !== undefined) {
    if (hasExternalFormulaRef(cell.f)) return cell.v ?? null
    return '=' + cell.f
  }
  return cell.v ?? null
}

/**
 * 超大工作簿的公式引擎：HyperFormula 运行在 Worker 中。
 *
 * 主线程只读取计算结果缓存，切换工作表、滚动、重绘都不会等待公式重算。
 * 编辑单元格时把增量更新发给 Worker，Worker 返回受影响的公式结果并刷新缓存。
 */
export class RemoteFormulaEngine implements FormulaEngineApi {
  readonly isRemote = true
  private worker: Worker
  private computed = new Map<string, Map<number, ComputedCell>>()
  private sheetNames = new Map<string, string>()
  private nameToSheetId = new Map<string, string>()
  private functionHelper: FormulaEngine | null = null
  private yieldToMain = createMainThreadYielder()
  private ready = false
  private calculating = false
  private disposed = false
  private calcSent = false
  private requestSeq = 0
  private pendingRequest = 0
  private fullRunning = false
  private fullAgain = false
  private pendingUpdates: Array<{ sheet: string; cells: FormulaCellUpdate[] }> = []

  constructor(
    private workbook: Workbook,
    private onStateChange: () => void,
  ) {
    this.worker = new Worker(new URL('./formula.worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (event) => this.handleMessage(event.data as FormulaWorkerResponse)
    this.worker.onerror = (event) => {
      console.error('[formula] Worker 异常', event.message)
      this.calculating = false
      this.fullRunning = false
      this.onStateChange()
    }
    for (const sheet of workbook.sheets) this.registerSheet(sheet)
  }

  get isCalculating(): boolean {
    return this.calculating
  }

  functions(): FormulaFunction[] {
    if (!this.functionHelper) this.functionHelper = new FormulaEngine()
    return this.functionHelper.functions()
  }

  hasSheet(sheet: Sheet): boolean {
    return this.sheetNames.has(sheet.id)
  }

  registerSheet(sheet: Sheet): void {
    if (this.sheetNames.has(sheet.id)) return
    this.sheetNames.set(sheet.id, sheet.name)
    this.nameToSheetId.set(sheet.name, sheet.id)
    if (this.calcSent) {
      const request: FormulaWorkerRequest = { type: 'addSheet', name: sheet.name }
      this.worker.postMessage(request)
    }
  }

  unregisterSheet(sheet: Sheet): void {
    const name = this.sheetNames.get(sheet.id)
    this.sheetNames.delete(sheet.id)
    if (name) this.nameToSheetId.delete(name)
    this.computed.delete(sheet.id)
    if (name && this.calcSent) {
      const request: FormulaWorkerRequest = { type: 'removeSheet', name }
      this.worker.postMessage(request)
    }
  }

  renameSheet(sheet: Sheet, name: string): void {
    const before = this.sheetNames.get(sheet.id)
    if (!before) return
    this.sheetNames.set(sheet.id, name)
    this.nameToSheetId.delete(before)
    this.nameToSheetId.set(name, sheet.id)
    if (this.calcSent) {
      const request: FormulaWorkerRequest = { type: 'renameSheet', from: before, to: name }
      this.worker.postMessage(request)
    }
  }

  markDirty(_sheet: Sheet): void {
    // 增量编辑由 setCells 直接发送给 Worker；这里不切回缓存值，避免结果闪空
  }

  isDirty(sheet: Sheet): boolean {
    return !this.ready && this.sheetNames.has(sheet.id)
  }

  setCells(sheet: Sheet, entries: FormulaCellEntry[]): void {
    const name = this.sheetNames.get(sheet.id)
    if (!name || !entries.length) return
    const cells: FormulaCellUpdate[] = entries.map((entry) => ({
      r: entry.r,
      c: entry.c,
      content: cellContent(entry.cell),
    }))
    this.sendUpdate(name, cells)
  }

  private sendUpdate(sheet: string, cells: FormulaCellUpdate[]): void {
    if (!this.calcSent) {
      this.pendingUpdates.push({ sheet, cells })
      return
    }
    const request: FormulaWorkerRequest = { type: 'update', sheet, cells }
    this.worker.postMessage(request)
  }

  ensureSynced(_sheet: Sheet): void {
    if (!this.ready) this.requestFull()
  }

  syncSheet(_sheet: Sheet): void {
    this.requestFull()
  }

  async syncSheetChunked(): Promise<boolean> {
    this.requestFull()
    return true
  }

  sheetHasFormula(sheet: Sheet): boolean {
    for (const cell of sheet.cells.values()) if (cell.f !== undefined) return true
    return false
  }

  getComputed(sheet: Sheet, r: number, c: number, cell: Cell | undefined): ComputedCell {
    if (!cell) return EMPTY_COMPUTED
    if (cell.f === undefined) return { value: (cell.v ?? null) as CellValue, error: null }
    const hit = this.computed.get(sheet.id)?.get(r * MAX_COLS + c)
    if (hit) return hit
    return { value: (cell.v ?? null) as CellValue, error: null }
  }

  destroy(): void {
    this.disposed = true
    this.worker.terminate()
    this.computed.clear()
    this.sheetNames.clear()
    this.nameToSheetId.clear()
    this.functionHelper?.destroy()
    this.functionHelper = null
  }

  private requestFull(): void {
    if (this.disposed) return
    if (this.fullRunning) {
      this.fullAgain = true
      return
    }
    this.fullRunning = true
    this.calculating = true
    this.onStateChange()
    void this.runFull()
  }

  private async runFull(): Promise<void> {
    const requestId = ++this.requestSeq
    this.pendingRequest = requestId
    const start = perfNow()
    try {
      const payload = await this.buildPayload()
      if (this.disposed) return
      perfLogDuration('formula.worker: snapshot', start, {
        sheets: payload.sheets.map((sheet) => ({
          name: sheet.name,
          cells: sheet.cellCount,
          formulas: sheet.formulas.length,
        })),
      })
      this.calcSent = true
      const request: FormulaWorkerRequest = { type: 'calculate', requestId, payload }
      this.worker.postMessage(request, formulaPayloadTransferables(payload))
      for (const update of this.pendingUpdates) {
        const message: FormulaWorkerRequest = {
          type: 'update',
          sheet: update.sheet,
          cells: update.cells,
        }
        this.worker.postMessage(message)
      }
      this.pendingUpdates = []
    } catch (err) {
      console.error('[formula] Worker 快照构建失败', err)
      this.calculating = false
      this.fullRunning = false
      this.onStateChange()
    }
  }

  private async buildPayload(): Promise<FormulaWorkbookPayload> {
    const sheets: FormulaSheetPayload[] = []
    const yieldToMain = this.yieldToMain
    for (const sheet of this.workbook.sheets) {
      const { maxRow, maxCol } = sheet.usedBounds()
      const rowCount = Math.max(0, maxRow + 1)
      const colCount = Math.max(0, maxCol + 1)
      const rows: number[] = []
      const cols: number[] = []
      const tags: number[] = []
      const valueIds: number[] = []
      const numbers: number[] = []
      const strings: string[] = []
      const stringIds = new Map<string, number>()
      const formulaIds: number[] = []
      const formulas: string[] = []
      const formulaLookup = new Map<string, number>()
      const internString = (value: string): number => {
        const found = stringIds.get(value)
        if (found !== undefined) return found
        const id = strings.length
        strings.push(value)
        stringIds.set(value, id)
        return id
      }
      const internFormula = (value: string): number => {
        const found = formulaLookup.get(value)
        if (found !== undefined) return found
        const id = formulas.length
        formulas.push(value)
        formulaLookup.set(value, id)
        return id
      }
      let seen = 0
      for (const [k, cell] of sheet.cells) {
        const externalFormula = cell.f !== undefined && hasExternalFormulaRef(cell.f)
        if (
          cell.f === undefined
            ? cell.v === undefined || cell.v === null
            : externalFormula && (cell.v === undefined || cell.v === null)
        ) {
          continue
        }
        const r = Math.floor(k / MAX_COLS)
        const c = k % MAX_COLS
        rows.push(r)
        cols.push(c)
        let tag = 0
        let valueId = -1
        let formulaId = -1
        if (cell.f !== undefined && !externalFormula) {
          formulaId = internFormula(cell.f)
        } else if (typeof cell.v === 'number') {
          tag = FORMULA_TAG_NUMBER
          valueId = numbers.length
          numbers.push(cell.v)
        } else if (typeof cell.v === 'boolean') {
          tag = FORMULA_TAG_BOOLEAN
          valueId = cell.v ? 1 : 0
        } else if (typeof cell.v === 'string') {
          tag = FORMULA_TAG_STRING
          valueId = internString(cell.v)
        }
        tags.push(tag)
        valueIds.push(valueId)
        formulaIds.push(formulaId)
        seen += 1
        if (seen % 20_000 === 0) await yieldToMain()
      }
      sheets.push({
        name: sheet.name,
        rowCount,
        colCount,
        cellCount: rows.length,
        rows: Int32Array.from(rows),
        cols: Int32Array.from(cols),
        tags: Uint8Array.from(tags),
        valueIds: Int32Array.from(valueIds),
        numbers: Float64Array.from(numbers),
        strings,
        formulaIds: Int32Array.from(formulaIds),
        formulas,
      })
      await yieldToMain()
    }
    return { sheets }
  }

  private handleMessage(message: FormulaWorkerResponse): void {
    if (this.disposed) return
    if (message.type === 'progress') {
      if (message.requestId === this.pendingRequest) {
        // 进度本身不需要重绘，只让状态栏保持“计算中”
      }
      return
    }
    if (message.type === 'error') {
      console.error('[formula] Worker 计算失败', message.message)
      if (message.requestId === this.pendingRequest) {
        this.pendingRequest = 0
        this.calculating = false
        this.fullRunning = false
        this.onStateChange()
        this.runAgainIfNeeded()
      }
      return
    }
    if (message.type === 'result') {
      const full = message.full
      if (full && message.requestId !== this.pendingRequest) return
      this.applyResults(message.payload, full)
      if (full) {
        this.pendingRequest = 0
        this.ready = true
        this.calculating = false
        this.fullRunning = false
        perfLog('formula.worker: ready', {
          sheets: message.payload.sheets.length,
          cells: message.payload.sheets.reduce((total, sheet) => total + sheet.cellCount, 0),
        })
        this.onStateChange()
        this.runAgainIfNeeded()
      } else {
        this.onStateChange()
      }
    }
  }

  private runAgainIfNeeded(): void {
    if (!this.fullAgain || this.disposed) return
    this.fullAgain = false
    this.requestFull()
  }

  private applyResults(payload: FormulaResultPayload, full: boolean): void {
    const target = full ? new Map<string, Map<number, ComputedCell>>() : this.computed
    for (const result of payload.sheets) {
      const sheetId = this.nameToSheetId.get(result.name)
      if (!sheetId) continue
      let map = target.get(sheetId)
      if (!map) {
        map = new Map<number, ComputedCell>()
        target.set(sheetId, map)
      }
      this.applyResultSheet(map, result)
    }
    if (full) this.computed = target
  }

  private applyResultSheet(map: Map<number, ComputedCell>, result: FormulaResultSheet): void {
    for (let i = 0; i < result.cellCount; i++) {
      const tag = result.tags[i]
      const valueId = result.valueIds[i]
      let computed: ComputedCell
      if (tag === FORMULA_TAG_NUMBER) {
        computed = { value: result.numbers[valueId], error: null }
      } else if (tag === FORMULA_TAG_STRING) {
        computed = { value: result.strings[valueId] ?? '', error: null }
      } else if (tag === FORMULA_TAG_BOOLEAN) {
        computed = { value: valueId !== 0, error: null }
      } else if (tag === FORMULA_TAG_ERROR) {
        computed = { value: null, error: result.strings[valueId] ?? '#ERROR!' }
      } else {
        computed = { value: null, error: null }
      }
      map.set(result.rows[i] * MAX_COLS + result.cols[i], computed)
    }
  }
}
