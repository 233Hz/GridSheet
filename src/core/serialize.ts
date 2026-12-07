import { strToU8, strFromU8, gzipSync, gunzipSync } from 'fflate'
import type { Cell, CellStyle, Range } from './types'
import { keyCol, keyRow } from './types'
import { Workbook } from './workbook'

export interface SerializedSheet {
  name: string
  color?: string
  freezeRows: number
  freezeCols: number
  cells: Array<[number, number, string | number | boolean | null, string | null, number | null]>
  merges: Array<[number, number, number, number]>
  colWidths: Array<[number, number]>
  rowHeights: Array<[number, number]>
}

export interface SerializedDoc {
  version: 1
  savedAt: number
  activeSheetIndex: number
  styles: CellStyle[]
  sheets: SerializedSheet[]
}

export function serializeWorkbook(workbook: Workbook, activeSheetId: string): SerializedDoc {
  const sheets: SerializedSheet[] = workbook.sheets.map((sheet) => {
    const cells: SerializedSheet['cells'] = []
    for (const [k, cell] of sheet.cells) {
      cells.push([
        keyRow(k),
        keyCol(k),
        cell.v === undefined ? null : cell.v,
        cell.f ?? null,
        cell.s ?? null,
      ])
    }
    return {
      name: sheet.name,
      color: sheet.color,
      freezeRows: sheet.freezeRows,
      freezeCols: sheet.freezeCols,
      cells,
      merges: sheet.merges.map((m) => [m.r1, m.c1, m.r2, m.c2] as [number, number, number, number]),
      colWidths: sheet.colAxis.overridesIn(),
      rowHeights: sheet.rowAxis.overridesIn(),
    }
  })
  return {
    version: 1,
    savedAt: Date.now(),
    activeSheetIndex: Math.max(0, workbook.sheets.findIndex((s) => s.id === activeSheetId)),
    styles: workbook.styles.toJSON(),
    sheets,
  }
}

export function workbookFromDoc(doc: SerializedDoc): Workbook {
  const workbook = new Workbook(false)
  workbook.styles.load(doc.styles ?? [])
  let fallbackName = 1
  for (const data of doc.sheets ?? []) {
    const sheet = workbook.addSheet(data.name || `工作表${fallbackName++}`)
    if (data.color) sheet.color = data.color
    sheet.freezeRows = data.freezeRows ?? 0
    sheet.freezeCols = data.freezeCols ?? 0
    for (const [r, c, v, f, s] of data.cells ?? []) {
      const cell: Cell = {}
      if (v !== null && v !== undefined) cell.v = v
      if (f !== null && f !== undefined && f !== '') cell.f = f
      if (s !== null && s !== undefined) cell.s = s
      if (cell.v === undefined && cell.f === undefined && cell.s === undefined) continue
      sheet.setRaw(r, c, cell)
    }
    if (data.merges?.length) {
      sheet.setMerges(
        data.merges.map(([r1, c1, r2, c2]) =>
          ({ r1, c1, r2, c2 }) as Range,
        ),
      )
    }
    if (data.colWidths?.length) sheet.colAxis.load(data.colWidths)
    if (data.rowHeights?.length) sheet.rowAxis.load(data.rowHeights)
  }
  if (!workbook.sheets.length) workbook.addSheet()
  return workbook
}

export function encodeDoc(doc: SerializedDoc): Uint8Array {
  const json = JSON.stringify(doc)
  return gzipSync(strToU8(json), { level: 3 })
}

export function decodeDoc(bytes: Uint8Array | ArrayBuffer): SerializedDoc {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const json = strFromU8(gunzipSync(data))
  return JSON.parse(json) as SerializedDoc
}
