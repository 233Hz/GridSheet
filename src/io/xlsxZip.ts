import { Inflate, strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { parseA1Ref } from '../core/types'

/**
 * 轻量 zip / workbook 元数据读取。
 *
 * 导入大文件时先只看 `xl/workbook.xml`、`xl/_rels/workbook.xml.rels` 和各表的
 * `<dimension ref>`（只解压每张表开头几 KB），就能弹出工作表选择对话框；
 * 用户确认后也只把选中的工作表重新打包交给 SheetJS，避免为未勾选的工作表
 * 付出完整的解析成本。
 */

export interface ZipSheetInfo {
  name: string
  path: string
  rows: number
  cols: number
}

export interface WorkbookSheetRef {
  name: string
  path: string
  rid: string | null
}

export interface WorkbookParts {
  workbookXml: string
  relsXml: string
  sheets: WorkbookSheetRef[]
}

interface ZipEntry {
  name: string
  method: number
  compressedSize: number
  localOffset: number
}

const EMPTY = new Uint8Array(0)

export function isZipFile(data: Uint8Array): boolean {
  return (
    data.length >= 4 &&
    data[0] === 0x50 &&
    data[1] === 0x4b &&
    data[2] === 0x03 &&
    data[3] === 0x04
  )
}

function u16(data: Uint8Array, offset: number): number {
  return data[offset] | (data[offset + 1] << 8)
}

function u32(data: Uint8Array, offset: number): number {
  return (
    (data[offset] |
      (data[offset + 1] << 8) |
      (data[offset + 2] << 16) |
      (data[offset + 3] << 24)) >>>
    0
  )
}

/** 读取 zip 中央目录；不支持的 zip64 返回 null，由调用方回退到整包解析 */
function readCentralDirectory(data: Uint8Array): Map<string, ZipEntry> | null {
  if (!isZipFile(data)) return null
  const min = Math.max(0, data.length - 65_557)
  let eocd = -1
  for (let i = data.length - 22; i >= min; i--) {
    if (u32(data, i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null
  const count = u16(data, eocd + 10)
  const cdOffset = u32(data, eocd + 16)
  if (cdOffset === 0xffffffff || count === 0xffff) return null

  const entries = new Map<string, ZipEntry>()
  let p = cdOffset
  for (let i = 0; i < count; i++) {
    if (p + 46 > data.length || u32(data, p) !== 0x02014b50) return null
    const method = u16(data, p + 10)
    const compressedSize = u32(data, p + 20)
    const nameLen = u16(data, p + 28)
    const extraLen = u16(data, p + 30)
    const commentLen = u16(data, p + 32)
    const localOffset = u32(data, p + 42)
    const name = strFromU8(data.subarray(p + 46, p + 46 + nameLen))
    entries.set(name, { name, method, compressedSize, localOffset })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

/** 解压单个 zip 条目的开头部分（用于从 `<dimension>` 读取规模） */
function inflateEntryPrefix(data: Uint8Array, entry: ZipEntry, maxBytes: number): Uint8Array {
  const local = entry.localOffset
  if (local + 30 > data.length || u32(data, local) !== 0x04034b50) return EMPTY
  const nameLen = u16(data, local + 26)
  const extraLen = u16(data, local + 28)
  const start = local + 30 + nameLen + extraLen
  const end = Math.min(data.length, start + entry.compressedSize)
  if (start >= end) return EMPTY
  if (entry.method === 0) return data.subarray(start, Math.min(end, start + maxBytes))
  if (entry.method !== 8) return EMPTY

  const chunks: Uint8Array[] = []
  let total = 0
  const inflate = new Inflate((chunk) => {
    if (total >= maxBytes) return
    const room = maxBytes - total
    chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk)
    total += Math.min(chunk.length, room)
  })
  const step = 1024
  for (let offset = start; offset < end && total < maxBytes; offset += step) {
    inflate.push(data.subarray(offset, Math.min(end, offset + step)), false)
  }
  if (!chunks.length) return EMPTY
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
}

function attr(tag: string | undefined, name: string): string | null {
  if (!tag) return null
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)
  return match ? decodeXml(match[1]) : null
}

function normalizeSheetPath(target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  if (target.startsWith('xl/')) return target
  return 'xl/' + target.replace(/^\.\//, '')
}

function isWorksheetPath(path: string): boolean {
  return /(^|\/)worksheets\/[^/]+\.xml$/i.test(path)
}

/** 读取 workbook.xml + rels（只解压这两个小文件） */
export function readWorkbookParts(data: Uint8Array): WorkbookParts | null {
  if (!isZipFile(data)) return null
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(data, {
      filter: (file) =>
        file.name === 'xl/workbook.xml' || file.name === 'xl/_rels/workbook.xml.rels',
    })
  } catch {
    return null
  }
  const workbookBytes = files['xl/workbook.xml']
  if (!workbookBytes) return null
  const workbookXml = strFromU8(workbookBytes)
  const relsBytes = files['xl/_rels/workbook.xml.rels']
  const relsXml = relsBytes ? strFromU8(relsBytes) : ''

  const relMap = new Map<string, string>()
  for (const match of relsXml.matchAll(/<Relationship\b[^>]*\/>/g)) {
    const id = attr(match[0], 'Id')
    const target = attr(match[0], 'Target')
    if (id && target) relMap.set(id, normalizeSheetPath(target))
  }

  const sheets: WorkbookSheetRef[] = []
  let index = 0
  for (const match of workbookXml.matchAll(/<sheet\b[^>]*\/>/g)) {
    const name = attr(match[0], 'name')
    if (!name) continue
    const rid = attr(match[0], 'r:id') ?? attr(match[0], 'id')
    const path = (rid && relMap.get(rid)) || `xl/worksheets/sheet${index + 1}.xml`
    sheets.push({ name, path, rid })
    index += 1
  }
  return { workbookXml, relsXml, sheets }
}

function dimensionOf(data: Uint8Array, entry: ZipEntry | undefined): { rows: number; cols: number } {
  if (!entry) return { rows: 0, cols: 0 }
  try {
    const prefix = inflateEntryPrefix(data, entry, 2048)
    if (!prefix.length) return { rows: 0, cols: 0 }
    let text = ''
    try {
      text = new TextDecoder('utf-8', { fatal: false }).decode(prefix)
    } catch {
      return { rows: 0, cols: 0 }
    }
    const match = /<dimension\b[^>]*\bref="([^"]+)"/.exec(text)
    if (!match) return { rows: 0, cols: 0 }
    const [startRef, endRef] = match[1].split(':')
    const start = parseA1Ref(startRef)
    const end = parseA1Ref(endRef ?? startRef)
    if (!start || !end) return { rows: 0, cols: 0 }
    return {
      rows: Math.max(0, end.r - start.r + 1),
      cols: Math.max(0, end.c - start.c + 1),
    }
  } catch {
    return { rows: 0, cols: 0 }
  }
}

/** 快速读取工作表名称与 `<dimension>` 规模；非 zip / 异常时返回 null */
export function inspectWorkbookZip(data: Uint8Array): ZipSheetInfo[] | null {
  const parts = readWorkbookParts(data)
  if (!parts) return null
  const entries = readCentralDirectory(data)
  if (!entries) return null
  return parts.sheets.map((sheet) => ({
    name: sheet.name,
    path: sheet.path,
    ...dimensionOf(data, entries.get(sheet.path)),
  }))
}

/**
 * 重新打包一个只包含选中工作表的最小 xlsx（其它 zip 条目原样保留）。
 * 失败时返回 null，调用方回退到解析整个文件。
 */
export function buildWorkbookSubset(data: Uint8Array, names: ReadonlySet<string>): Uint8Array | null {
  const parts = readWorkbookParts(data)
  if (!parts) return null
  const keepPaths = new Set(
    parts.sheets.filter((sheet) => names.has(sheet.name)).map((sheet) => sheet.path),
  )
  if (!keepPaths.size) return null

  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(data, {
      filter: (file) =>
        (isWorksheetPath(file.name) ? keepPaths.has(file.name) : file.name !== 'xl/calcChain.xml'),
    })
  } catch {
    return null
  }
  if (!files['xl/workbook.xml']) return null

  const keepRids = new Set<string>()
  const workbookXml = parts.workbookXml.replace(
    /<sheet\b[^>]*?(?:\/>|>[\s\S]*?<\/sheet>)/g,
    (tag) => {
      const name = attr(tag, 'name')
      if (!name || !names.has(name)) return ''
      const rid = attr(tag, 'r:id') ?? attr(tag, 'id')
      if (rid) keepRids.add(rid)
      return tag
    },
  )
  if (!keepRids.size) return null
  const relsXml = parts.relsXml.replace(/<Relationship\b[^>]*\/>/g, (tag) => {
    const type = attr(tag, 'Type') ?? ''
    const id = attr(tag, 'Id')
    if (type.endsWith('/calcChain')) return ''
    if (type.endsWith('/worksheet') && id && !keepRids.has(id)) return ''
    return tag
  })

  files['xl/workbook.xml'] = strToU8(workbookXml)
  if (parts.relsXml) files['xl/_rels/workbook.xml.rels'] = strToU8(relsXml)
  try {
    // level 0：这里只是为了交给 SheetJS 再解压一次，不值得再花时间压缩
    return zipSync(files, { level: 0 })
  } catch {
    return null
  }
}
