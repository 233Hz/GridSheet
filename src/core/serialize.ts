import { strToU8, strFromU8, gzipSync, gunzipSync } from 'fflate'
import type { Cell, CellStyle, Range, SheetLink } from './types'
import { keyCol, keyRow } from './types'
import { Workbook, nextLinkId } from './workbook'
import { perfLog, perfLogDuration, perfLogIfSlow, perfNow } from './perfLog'

export interface SerializedSheet {
  name: string
  color?: string
  freezeRows: number
  freezeCols: number
  cells: Array<[number, number, string | number | boolean | null, string | null, number | null]>
  merges: Array<[number, number, number, number]>
  colWidths: Array<[number, number]>
  rowHeights: Array<[number, number]>
  /** 手动 / 导入的隐藏行、列（筛选临时隐藏不写入存档） */
  hiddenRows?: number[]
  hiddenCols?: number[]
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

function serializeLinks(workbook: Workbook): SerializedLink[] {
  return workbook.links.flatMap((link) => {
    const a = workbook.sheetById(link.a.sheetId)
    const b = workbook.sheetById(link.b.sheetId)
    if (!a || !b) return []
    return [
      {
        a: { sheet: a.name, col: link.a.col, r1: link.a.r1, r2: link.a.r2 },
        b: { sheet: b.name, col: link.b.col, r1: link.b.r1, r2: link.b.r2 },
      },
    ]
  })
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
      hiddenRows: [...sheet.manualHiddenRows].sort((a, b) => a - b),
      hiddenCols: [...sheet.manualHiddenCols].sort((a, b) => a - b),
    }
  })
  return {
    version: 1,
    savedAt: Date.now(),
    activeSheetIndex: Math.max(0, workbook.sheets.findIndex((s) => s.id === activeSheetId)),
    styles: workbook.styles.toJSON(),
    sheets,
    links: serializeLinks(workbook),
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
    for (const r of data.hiddenRows ?? []) sheet.setManualRowHidden(r, true)
    for (const c of data.hiddenCols ?? []) sheet.setManualColHidden(c, true)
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

export interface EncodeWorkbookOptions {
  /** 每批序列化的单元格数量（默认 2 万） */
  chunkSize?: number
  /** 批次之间让出主线程 */
  yieldToMain?: () => Promise<void>
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * 分块序列化 + 流式 gzip：把「构建 cells 数组」「JSON.stringify」拆成小批，
 * 批间让出主线程，避免大文档自动存档时出现数百毫秒的卡顿。
 * 产出的 JSON 与 serializeWorkbook + encodeDoc 完全一致。
 */
export async function encodeWorkbookAsync(
  workbook: Workbook,
  activeSheetId: string,
  options: EncodeWorkbookOptions = {},
): Promise<Uint8Array> {
  const encodeStart = perfNow()
  if (!hasStreamCompression()) return encodeDoc(serializeWorkbook(workbook, activeSheetId))
  const chunkSize = Math.max(1000, options.chunkSize ?? 20_000)
  const yieldToMain =
    options.yieldToMain ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  perfLog('autosave.encode: start', {
    sheets: workbook.sheets.map((sheet) => ({ name: sheet.name, cells: sheet.cells.size })),
    active: workbook.sheetById(activeSheetId)?.name,
  })

  const compression = new CompressionStream('gzip')
  const writer = compression.writable.getWriter()
  const reader = compression.readable.getReader()
  const encoder = new TextEncoder()
  const output: Uint8Array[] = []
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) output.push(value)
    }
  })().catch(() => {
    // 生成过程中出错时压缩流会被 abort，这里吞掉对应的读取异常
  })
  const push = (text: string) => writer.write(encoder.encode(text))

  try {
    const sheetIndex = Math.max(0, workbook.sheets.findIndex((sheet) => sheet.id === activeSheetId))
    await push(
      `{"version":1,"savedAt":${Date.now()},"activeSheetIndex":${sheetIndex},"styles":${JSON.stringify(workbook.styles.toJSON())},"sheets":[`,
    )
    for (let s = 0; s < workbook.sheets.length; s++) {
      const sheet = workbook.sheets[s]
      const sheetStart = perfNow()
      if (s > 0) await push(',')
      const color = sheet.color ? `,"color":${JSON.stringify(sheet.color)}` : ''
      await push(
        `{"name":${JSON.stringify(sheet.name)}${color},"freezeRows":${sheet.freezeRows},"freezeCols":${sheet.freezeCols},"cells":[`,
      )
      // 先取快照，避免序列化期间用户编辑导致同一张表前后不一致
      const snapshotStart = perfNow()
      const entries = [...sheet.cells]
      perfLogIfSlow('autosave.encode: snapshot', snapshotStart, 10, {
        sheet: sheet.name,
        cells: entries.length,
      })
      let maxChunkMs = 0
      for (let i = 0; i < entries.length; i += chunkSize) {
        const chunkStart = perfNow()
        const end = Math.min(i + chunkSize, entries.length)
        const part: SerializedSheet['cells'] = []
        for (let j = i; j < end; j++) {
          const [k, cell] = entries[j]
          part.push([
            keyRow(k),
            keyCol(k),
            cell.v === undefined ? null : cell.v,
            cell.f ?? null,
            cell.s ?? null,
          ])
        }
        // JSON.stringify(part) 形如 "[[...],[...]]"，去掉首尾方括号后拼接
        const json = JSON.stringify(part)
        await push((i > 0 ? ',' : '') + json.slice(1, -1))
        const chunkMs = perfNow() - chunkStart
        if (chunkMs > maxChunkMs) maxChunkMs = chunkMs
        if (chunkMs >= 15) {
          perfLog('autosave.encode: chunk', {
            sheet: sheet.name,
            cells: end - i,
            ms: Math.round(chunkMs * 10) / 10,
          })
        }
        await yieldToMain()
      }
      const merges = JSON.stringify(sheet.merges.map((m) => [m.r1, m.c1, m.r2, m.c2]))
      const hiddenRows = JSON.stringify([...sheet.manualHiddenRows].sort((a, b) => a - b))
      const hiddenCols = JSON.stringify([...sheet.manualHiddenCols].sort((a, b) => a - b))
      await push(
        `],"merges":${merges},"colWidths":${JSON.stringify(sheet.colAxis.overridesIn())},"rowHeights":${JSON.stringify(sheet.rowAxis.overridesIn())},"hiddenRows":${hiddenRows},"hiddenCols":${hiddenCols}}`,
      )
      await yieldToMain()
      perfLogDuration('autosave.encode: sheet', sheetStart, {
        sheet: sheet.name,
        cells: entries.length,
        maxChunkMs: Math.round(maxChunkMs * 10) / 10,
      })
    }
    await push(`],"links":${JSON.stringify(serializeLinks(workbook))}}`)
    await writer.close()
  } catch (err) {
    try {
      await writer.abort(err)
    } catch {
      // ignore
    }
    throw err
  }
  await pump
  const bytes = concatBytes(output)
  perfLogDuration('autosave.encode: done', encodeStart, {
    bytes: bytes.length,
    sheets: workbook.sheets.length,
    active: workbook.sheetById(activeSheetId)?.name,
  })
  return bytes
}
