import type { Cell, CellStyle } from '../core/types'
import { Workbook } from '../core/workbook'

/**
 * Worker → 主线程的内部传输格式。
 *
 * 不再把整本工作簿序列化成十几 MB 的 JSON 字符串，而是每个工作表一组
 * 列式 TypedArray + 字符串表，`postMessage` 时把底层 ArrayBuffer 直接转移，
 * 主线程按索引重建稀疏单元格，避免 JSON.parse 与上百万个临时对象。
 * 该格式只用于导入传输，IndexedDB 存档仍然是 `SerializedDoc`。
 */

/** 单元格值类型：0 空、1 数字、2 字符串、3 布尔 */
export const COLUMNAR_TAG_EMPTY = 0
export const COLUMNAR_TAG_NUMBER = 1
export const COLUMNAR_TAG_STRING = 2
export const COLUMNAR_TAG_BOOLEAN = 3

export interface ColumnarSheetData {
  name: string
  color?: string
  freezeRows: number
  freezeCols: number
  /** 数据范围（对话框展示用） */
  rowCount: number
  colCount: number
  cellCount: number
  rows: Int32Array
  cols: Int32Array
  tags: Uint8Array
  /** 数字 → numbers 下标；字符串 → strings 下标；布尔 → 0/1 */
  valueIds: Int32Array
  numbers: Float64Array
  strings: string[]
  /** -1 表示没有公式，否则是 formulas 下标 */
  formulaIds: Int32Array
  formulas: string[]
  /** -1 表示没有样式，否则是 ColumnarWorkbookData.styles 下标 */
  styleIds: Int32Array
  merges: Array<[number, number, number, number]>
  colWidths: Array<[number, number]>
  rowHeights: Array<[number, number]>
  hiddenRows: number[]
  hiddenCols: number[]
}

export interface ColumnarWorkbookData {
  version: 1
  styles: CellStyle[]
  sheets: ColumnarSheetData[]
}

function cellAt(sheet: ColumnarSheetData, index: number): Cell | null {
  const tag = sheet.tags[index]
  const formulaId = sheet.formulaIds[index]
  const styleId = sheet.styleIds[index]
  if (tag === COLUMNAR_TAG_EMPTY && formulaId < 0 && styleId < 0) return null

  const cell: Cell = {}
  if (tag === COLUMNAR_TAG_NUMBER) cell.v = sheet.numbers[sheet.valueIds[index]]
  else if (tag === COLUMNAR_TAG_STRING) cell.v = sheet.strings[sheet.valueIds[index]]
  else if (tag === COLUMNAR_TAG_BOOLEAN) cell.v = sheet.valueIds[index] !== 0
  if (formulaId >= 0) cell.f = sheet.formulas[formulaId]
  if (styleId >= 0) cell.s = styleId
  return cell
}

function addSheet(workbook: Workbook, data: ColumnarSheetData): void {
  const sheet = workbook.addSheet(data.name)
  if (data.color) sheet.color = data.color
  sheet.freezeRows = data.freezeRows
  sheet.freezeCols = data.freezeCols
  for (let i = 0; i < data.cellCount; i++) {
    const cell = cellAt(data, i)
    if (!cell) continue
    sheet.loadCell(data.rows[i], data.cols[i], cell)
  }
  if (data.merges.length) {
    sheet.setMerges(
      data.merges.map(([r1, c1, r2, c2]) => ({ r1, c1, r2, c2 })),
    )
  }
  if (data.colWidths.length) {
    for (const [c, px] of data.colWidths) sheet.colAxis.setSize(c, px)
  }
  if (data.rowHeights.length) {
    for (const [r, px] of data.rowHeights) sheet.rowAxis.setSize(r, px)
  }
  for (const r of data.hiddenRows) sheet.setManualRowHidden(r, true)
  for (const c of data.hiddenCols) sheet.setManualColHidden(c, true)
}

/** 同步重建（测试与旧代码路径用） */
export function workbookFromColumnar(
  data: ColumnarWorkbookData,
  onlyNames?: ReadonlySet<string>,
): Workbook {
  const workbook = new Workbook(false)
  workbook.styles.load(data.styles ?? [])
  for (const sheet of data.sheets ?? []) {
    if (onlyNames && !onlyNames.has(sheet.name)) continue
    addSheet(workbook, sheet)
  }
  if (!workbook.sheets.length) workbook.addSheet()
  return workbook
}

export interface RebuildOptions {
  /** 每批写入的单元格数量（默认 2 万） */
  chunkSize?: number
  yieldToMain?: () => Promise<void>
  isCancelled?: () => boolean
  /** 0..1 */
  onProgress?: (ratio: number) => void
}

/**
 * 分帧重建：每批约 2 万格，批间让出主线程并回报进度。
 * 被取消时返回 null，调用方不应继续使用半成品工作簿。
 */
export async function workbookFromColumnarAsync(
  data: ColumnarWorkbookData,
  onlyNames?: ReadonlySet<string>,
  options: RebuildOptions = {},
): Promise<Workbook | null> {
  const chunkSize = Math.max(1000, options.chunkSize ?? 20_000)
  const yieldToMain =
    options.yieldToMain ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  const sheets = (data.sheets ?? []).filter((sheet) => !onlyNames || onlyNames.has(sheet.name))
  const total = sheets.reduce((sum, sheet) => sum + sheet.cellCount, 0)

  const workbook = new Workbook(false)
  workbook.styles.load(data.styles ?? [])
  let done = 0
  for (const sheetData of sheets) {
    if (options.isCancelled?.()) return null
    const sheet = workbook.addSheet(sheetData.name)
    if (sheetData.color) sheet.color = sheetData.color
    sheet.freezeRows = sheetData.freezeRows
    sheet.freezeCols = sheetData.freezeCols
    for (let start = 0; start < sheetData.cellCount; start += chunkSize) {
      const end = Math.min(start + chunkSize, sheetData.cellCount)
      for (let i = start; i < end; i++) {
        const cell = cellAt(sheetData, i)
        if (!cell) continue
        sheet.loadCell(sheetData.rows[i], sheetData.cols[i], cell)
      }
      done += end - start
      if (options.isCancelled?.()) return null
      await yieldToMain()
      if (options.isCancelled?.()) return null
      options.onProgress?.(total > 0 ? Math.min(1, done / total) : 1)
    }
    if (sheetData.merges.length) {
      sheet.setMerges(sheetData.merges.map(([r1, c1, r2, c2]) => ({ r1, c1, r2, c2 })))
    }
    if (sheetData.colWidths.length) {
      for (const [c, px] of sheetData.colWidths) sheet.colAxis.setSize(c, px)
    }
    if (sheetData.rowHeights.length) {
      for (const [r, px] of sheetData.rowHeights) sheet.rowAxis.setSize(r, px)
    }
    for (const r of sheetData.hiddenRows) sheet.setManualRowHidden(r, true)
    for (const c of sheetData.hiddenCols) sheet.setManualColHidden(c, true)
  }
  if (!workbook.sheets.length) workbook.addSheet()
  options.onProgress?.(1)
  return workbook
}

/** 收集需要 zero-copy 转移的缓冲区 */
export function columnarTransferables(data: ColumnarWorkbookData): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  for (const sheet of data.sheets) {
    for (const array of [
      sheet.rows,
      sheet.cols,
      sheet.tags,
      sheet.valueIds,
      sheet.numbers,
      sheet.formulaIds,
      sheet.styleIds,
    ]) {
      buffers.add(array.buffer as ArrayBuffer)
    }
  }
  return [...buffers]
}
