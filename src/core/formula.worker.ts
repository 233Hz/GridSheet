import { DetailedCellError, HyperFormula } from 'hyperformula'
import type { ExportedChange, RawCellContent } from 'hyperformula'
import { MAX_COLS, MAX_ROWS } from './types'
import type {
  FormulaResultPayload,
  FormulaResultSheet,
  FormulaSheetPayload,
  FormulaWorkerRequest,
  FormulaWorkerResponse,
} from './formulaProtocol'
import {
  FORMULA_TAG_BOOLEAN,
  FORMULA_TAG_EMPTY,
  FORMULA_TAG_ERROR,
  FORMULA_TAG_NUMBER,
  FORMULA_TAG_STRING,
  formulaResultTransferables,
} from './formulaProtocol'

interface WorkerScope {
  onmessage: ((event: MessageEvent<FormulaWorkerRequest>) => void) | null
  postMessage: (message: FormulaWorkerResponse, transfer?: Transferable[]) => void
}

const scope = self as unknown as WorkerScope

let engine = createEngine()
const nameToId = new Map<string, number>()
const idToName = new Map<number, string>()

function createEngine(): HyperFormula {
  return HyperFormula.buildEmpty({
    licenseKey: 'gpl-v3',
    maxRows: MAX_ROWS,
    maxColumns: MAX_COLS,
    precisionRounding: 10,
    smartRounding: true,
  })
}

function contentAt(sheet: FormulaSheetPayload, index: number): RawCellContent {
  const formulaId = sheet.formulaIds[index]
  if (formulaId >= 0) return '=' + sheet.formulas[formulaId]
  const tag = sheet.tags[index]
  const valueId = sheet.valueIds[index]
  if (tag === FORMULA_TAG_NUMBER) return sheet.numbers[valueId]
  if (tag === FORMULA_TAG_STRING) return sheet.strings[valueId] ?? null
  if (tag === FORMULA_TAG_BOOLEAN) return valueId !== 0
  return null
}

function resetSheets(sheets: FormulaSheetPayload[]): void {
  nameToId.clear()
  idToName.clear()
  for (const sheet of sheets) {
    engine.addSheet(sheet.name)
    const id = engine.getSheetId(sheet.name)
    if (id === undefined) continue
    nameToId.set(sheet.name, id)
    idToName.set(id, sheet.name)
  }
}

function writeSheet(sheet: FormulaSheetPayload, id: number): void {
  const grid = Math.max(1, sheet.rowCount * sheet.colCount)
  if (grid <= 6_000_000) {
    const matrix: RawCellContent[][] = new Array(sheet.rowCount)
    for (let r = 0; r < sheet.rowCount; r++) matrix[r] = new Array(sheet.colCount).fill(null)
    for (let i = 0; i < sheet.cellCount; i++) {
      const r = sheet.rows[i]
      const c = sheet.cols[i]
      if (r < sheet.rowCount && c < sheet.colCount) matrix[r][c] = contentAt(sheet, i)
    }
    engine.setSheetContent(id, matrix)
    return
  }
  // 极宽或极长的工作表：按行写入，避免构造巨型二维数组
  const rows = new Map<number, RawCellContent[]>()
  for (let i = 0; i < sheet.cellCount; i++) {
    const r = sheet.rows[i]
    let row = rows.get(r)
    if (!row) {
      row = new Array(sheet.colCount).fill(null)
      rows.set(r, row)
    }
    row[sheet.cols[i]] = contentAt(sheet, i)
  }
  for (const [r, row] of rows) {
    engine.setCellContents({ sheet: id, row: r, col: 0 }, [row])
  }
}

function encodeValue(raw: unknown): {
  tag: number
  valueId: number
  number?: number
  string?: string
} {
  if (raw === null || raw === undefined) return { tag: FORMULA_TAG_EMPTY, valueId: -1 }
  if (raw instanceof DetailedCellError) {
    return { tag: FORMULA_TAG_ERROR, valueId: -1, string: raw.value }
  }
  if (typeof raw === 'object' && raw !== null && 'value' in raw && 'type' in raw) {
    const err = raw as { value: string; type: string }
    return {
      tag: err.type === 'ERROR' ? FORMULA_TAG_ERROR : FORMULA_TAG_EMPTY,
      valueId: -1,
      string: err.value,
    }
  }
  if (typeof raw === 'number') return { tag: FORMULA_TAG_NUMBER, valueId: -1, number: raw }
  if (typeof raw === 'boolean') return { tag: FORMULA_TAG_BOOLEAN, valueId: raw ? 1 : 0 }
  return { tag: FORMULA_TAG_STRING, valueId: -1, string: String(raw) }
}

function buildResultSheet(
  name: string,
  entries: Array<{ r: number; c: number; raw: unknown }>,
): FormulaResultSheet {
  const rows = new Int32Array(entries.length)
  const cols = new Int32Array(entries.length)
  const tags = new Uint8Array(entries.length)
  const valueIds = new Int32Array(entries.length)
  const numbers: number[] = []
  const strings: string[] = []
  const stringIds = new Map<string, number>()
  const intern = (text: string): number => {
    const found = stringIds.get(text)
    if (found !== undefined) return found
    const id = strings.length
    strings.push(text)
    stringIds.set(text, id)
    return id
  }
  entries.forEach((entry, i) => {
    const encoded = encodeValue(entry.raw)
    rows[i] = entry.r
    cols[i] = entry.c
    tags[i] = encoded.tag
    if (encoded.tag === FORMULA_TAG_NUMBER) {
      valueIds[i] = numbers.length
      numbers.push(encoded.number as number)
    } else if (encoded.tag === FORMULA_TAG_STRING || encoded.tag === FORMULA_TAG_ERROR) {
      valueIds[i] = intern(encoded.string ?? '')
    } else if (encoded.tag === FORMULA_TAG_BOOLEAN) {
      valueIds[i] = encoded.valueId
    } else {
      valueIds[i] = -1
    }
  })
  return {
    name,
    cellCount: entries.length,
    rows,
    cols,
    tags,
    valueIds,
    numbers: Float64Array.from(numbers),
    strings,
  }
}

function calculate(requestId: number, payload: { sheets: FormulaSheetPayload[] }): void {
  try {
    engine.destroy()
    engine = createEngine()
    const total = Math.max(1, payload.sheets.length)
    payload.sheets.forEach((sheet, index) => {
      scope.postMessage({
        type: 'progress',
        requestId,
        ratio: (index / total) * 0.9,
        label: `载入 ${sheet.name}`,
      })
    })
    resetSheets(payload.sheets)
    engine.suspendEvaluation()
    for (const sheet of payload.sheets) {
      const id = nameToId.get(sheet.name)
      if (id === undefined) continue
      writeSheet(sheet, id)
    }
    scope.postMessage({
      type: 'progress',
      requestId,
      ratio: 0.95,
      label: '正在计算公式…',
    })
    engine.resumeEvaluation()

    const results: FormulaResultSheet[] = []
    for (const sheet of payload.sheets) {
      const id = nameToId.get(sheet.name)
      if (id === undefined) continue
      const entries: Array<{ r: number; c: number; raw: unknown }> = []
      for (let i = 0; i < sheet.cellCount; i++) {
        if (sheet.formulaIds[i] < 0) continue
        const r = sheet.rows[i]
        const c = sheet.cols[i]
        let raw: unknown = null
        try {
          raw = engine.getCellValue({ sheet: id, row: r, col: c })
        } catch {
          raw = null
        }
        entries.push({ r, c, raw })
      }
      results.push(buildResultSheet(sheet.name, entries))
    }
    const result: FormulaResultPayload = { sheets: results }
    scope.postMessage(
      { type: 'result', requestId, full: true, payload: result },
      formulaResultTransferables(result),
    )
  } catch (err) {
    scope.postMessage({
      type: 'error',
      requestId,
      message: err instanceof Error ? err.message : String(err),
    })
  }
}

function update(sheetName: string, cells: Array<{ r: number; c: number; content: RawCellContent }>): void {
  const id = nameToId.get(sheetName)
  if (id === undefined) return
  const grouped = new Map<string, Array<{ r: number; c: number; raw: unknown }>>()
  let changes: ExportedChange[] = []
  try {
    changes = engine.batch(() => {
      for (const cell of cells) {
        engine.setCellContents({ sheet: id, row: cell.r, col: cell.c }, [[cell.content]])
      }
    })
  } catch {
    changes = []
  }
  for (const change of changes) {
    if (!('address' in change)) continue
    const name = idToName.get(change.address.sheet)
    if (!name) continue
    let entries = grouped.get(name)
    if (!entries) {
      entries = []
      grouped.set(name, entries)
    }
    entries.push({ r: change.address.row, c: change.address.col, raw: change.value })
  }
  const result: FormulaResultPayload = {
    sheets: [...grouped.entries()].map(([name, entries]) => buildResultSheet(name, entries)),
  }
  scope.postMessage(
    { type: 'result', requestId: 0, full: false, payload: result },
    formulaResultTransferables(result),
  )
}

function addSheet(name: string): void {
  if (nameToId.has(name)) return
  engine.addSheet(name)
  const id = engine.getSheetId(name)
  if (id === undefined) return
  nameToId.set(name, id)
  idToName.set(id, name)
}

function removeSheet(name: string): void {
  const id = nameToId.get(name)
  if (id === undefined) return
  nameToId.delete(name)
  idToName.delete(id)
  try {
    engine.removeSheet(id)
  } catch {
    // ignore
  }
}

function renameSheet(from: string, to: string): void {
  const id = nameToId.get(from)
  if (id === undefined) return
  try {
    engine.renameSheet(id, to)
    nameToId.delete(from)
    nameToId.set(to, id)
    idToName.set(id, to)
  } catch {
    // ignore
  }
}

scope.onmessage = (event) => {
  const message = event.data
  if (message.type === 'calculate') {
    calculate(message.requestId, message.payload)
    return
  }
  if (message.type === 'update') {
    update(message.sheet, message.cells)
    return
  }
  if (message.type === 'addSheet') {
    addSheet(message.name)
    return
  }
  if (message.type === 'removeSheet') {
    removeSheet(message.name)
    return
  }
  if (message.type === 'renameSheet') {
    renameSheet(message.from, message.to)
  }
}
