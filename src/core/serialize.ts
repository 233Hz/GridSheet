import { strToU8, strFromU8, gzipSync, gunzipSync } from 'fflate'
import type { Cell, CellStyle, Range, SheetLink } from './types'
import { keyCol, keyRow } from './types'
import { Workbook, nextLinkId } from './workbook'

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

export interface SerializedLinkSide {
  sheet: string
  col: number
  r1: number
  r2: number
}

export interface SerializedLink {
  a: SerializedLinkSide
  b: SerializedLinkSide
}

export interface SerializedDoc {
  version: 1
  savedAt: number
  activeSheetIndex: number
  styles: CellStyle[]
  sheets: SerializedSheet[]
  /** 追加字段：旧版本存档没有此项 */
  links?: SerializedLink[]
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
    links: workbook.links.flatMap((link) => {
      const a = workbook.sheetById(link.a.sheetId)
      const b = workbook.sheetById(link.b.sheetId)
      if (!a || !b) return []
      return [
        {
          a: { sheet: a.name, col: link.a.col, r1: link.a.r1, r2: link.a.r2 },
          b: { sheet: b.name, col: link.b.col, r1: link.b.r1, r2: link.b.r2 },
        },
      ]
    }),
  }
}

export function workbookFromDoc(
  doc: SerializedDoc,
  onlyNames?: ReadonlySet<string>,
): Workbook {
  const workbook = new Workbook(false)
  workbook.styles.load(doc.styles ?? [])
  let fallbackName = 1
  for (const data of doc.sheets ?? []) {
    if (onlyNames && !onlyNames.has(data.name)) continue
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
      sheet.loadCell(r, c, cell)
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

  const byName = new Map(workbook.sheets.map((sheet) => [sheet.name, sheet.id]))
  for (const link of doc.links ?? []) {
    const a = byName.get(link.a?.sheet)
    const b = byName.get(link.b?.sheet)
    if (!a || !b) continue
    const restored: SheetLink = {
      id: nextLinkId(),
      a: {
        sheetId: a,
        col: Math.max(0, link.a.col),
        r1: Math.max(0, Math.min(link.a.r1, link.a.r2)),
        r2: Math.max(0, Math.max(link.a.r1, link.a.r2)),
      },
      b: {
        sheetId: b,
        col: Math.max(0, link.b.col),
        r1: Math.max(0, Math.min(link.b.r1, link.b.r2)),
        r2: Math.max(0, Math.max(link.b.r1, link.b.r2)),
      },
    }
    workbook.links.push(restored)
  }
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

function hasStreamCompression(): boolean {
  return typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined'
}

/**
 * 异步 gzip 编码：优先使用浏览器原生 CompressionStream，
 * 压缩过程不阻塞主线程；不支持时退回同步实现。
 */
export async function encodeDocAsync(doc: SerializedDoc): Promise<Uint8Array> {
  if (!hasStreamCompression()) return encodeDoc(doc)
  const json = JSON.stringify(doc)
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))
  const buffer = await new Response(stream).arrayBuffer()
  return new Uint8Array(buffer)
}

/** 异步 gzip 解码，减少打开大文档时的主线程阻塞 */
export async function decodeDocAsync(bytes: Uint8Array | ArrayBuffer): Promise<SerializedDoc> {
  if (!hasStreamCompression()) return decodeDoc(bytes)
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const stream = new Blob([data as unknown as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
  const json = await new Response(stream).text()
  return JSON.parse(json) as SerializedDoc
}
