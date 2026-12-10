/**
 * 主线程 ↔ 公式 Worker 的传输格式。
 *
 * 工作簿快照和计算结果都使用列式 TypedArray + 字符串表，
 * 避免对百万级单元格做 JSON 序列化或一次性结构化克隆大量对象。
 */

/** 0 空、1 数字、2 字符串、3 布尔、4 错误 */
export const FORMULA_TAG_EMPTY = 0
export const FORMULA_TAG_NUMBER = 1
export const FORMULA_TAG_STRING = 2
export const FORMULA_TAG_BOOLEAN = 3
export const FORMULA_TAG_ERROR = 4

export interface FormulaSheetPayload {
  name: string
  rowCount: number
  colCount: number
  cellCount: number
  rows: Int32Array
  cols: Int32Array
  tags: Uint8Array
  valueIds: Int32Array
  numbers: Float64Array
  strings: string[]
  formulaIds: Int32Array
  formulas: string[]
}

export interface FormulaWorkbookPayload {
  sheets: FormulaSheetPayload[]
}

export interface FormulaResultSheet {
  name: string
  cellCount: number
  rows: Int32Array
  cols: Int32Array
  tags: Uint8Array
  valueIds: Int32Array
  numbers: Float64Array
  strings: string[]
}

export interface FormulaResultPayload {
  sheets: FormulaResultSheet[]
}

export interface FormulaCellUpdate {
  r: number
  c: number
  /** 公式不带 =；null 表示清空 */
  content: string | number | boolean | null
}

export type FormulaWorkerRequest =
  | { type: 'calculate'; requestId: number; payload: FormulaWorkbookPayload }
  | { type: 'update'; sheet: string; cells: FormulaCellUpdate[] }
  | { type: 'addSheet'; name: string }
  | { type: 'removeSheet'; name: string }
  | { type: 'renameSheet'; from: string; to: string }

export type FormulaWorkerResponse =
  | { type: 'progress'; requestId: number; ratio: number; label: string }
  | { type: 'result'; requestId: number; full: boolean; payload: FormulaResultPayload }
  | { type: 'error'; requestId: number; message: string }

export function formulaPayloadTransferables(payload: FormulaWorkbookPayload): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  for (const sheet of payload.sheets) {
    for (const array of [
      sheet.rows,
      sheet.cols,
      sheet.tags,
      sheet.valueIds,
      sheet.numbers,
      sheet.formulaIds,
    ]) {
      buffers.add(array.buffer as ArrayBuffer)
    }
  }
  return [...buffers]
}

export function formulaResultTransferables(payload: FormulaResultPayload): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  for (const sheet of payload.sheets) {
    for (const array of [sheet.rows, sheet.cols, sheet.tags, sheet.valueIds, sheet.numbers]) {
      buffers.add(array.buffer as ArrayBuffer)
    }
  }
  return [...buffers]
}
