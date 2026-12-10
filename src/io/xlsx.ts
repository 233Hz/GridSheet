import { strToU8, zipSync } from 'fflate'
import * as XLSX from 'xlsx'
import type { EditorModel } from '../core/model'
import { colLabel, MAX_COLS, MAX_ROWS, parseA1Ref } from '../core/types'
import type { Cell, CellStyle, NumberFormatId } from '../core/types'
import { dateToSerial, mapExcelNumberFormat } from '../core/format'
import { StyleRegistry } from '../core/style'
import { readXlsxExtras } from './xlsxStyles'
import type { SheetExtras } from './xlsxStyles'
import { buildWorkbookSubset, isZipFile, readWorkbookParts } from './xlsxZip'
import { workbookFromColumnar } from './xlsxColumnar'
import type { ColumnarSheetData, ColumnarWorkbookData } from './xlsxColumnar'

// ---------------------------------------------------------------------------
// 导出：自研最小 xlsx 写入器（样式完整，不依赖 SheetJS Pro）
// ---------------------------------------------------------------------------

const FONT_NAME = 'Microsoft YaHei'
const DEFAULT_FONT_COLOR = 'FF111111'

const NUMFMT: Partial<Record<NumberFormatId, string>> = {
  number: '#,##0.00',
  integer: '#,##0',
  currency: '¥#,##0.00',
  percent: '0.00%',
  date: 'yyyy/m/d',
  datetime: 'yyyy/m/d h:mm',
  time: 'hh:mm:ss',
  scientific: '0.000000E+00',
}

function esc(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function argb(color: string | undefined): string | null {
  if (!color) return null
  let hex = color.replace('#', '')
  if (hex.length === 3) hex = hex.split('').map((x) => x + x).join('')
  if (hex.length === 8) return hex.toUpperCase()
  if (hex.length !== 6) return null
  return 'FF' + hex.toUpperCase()
}

class StyleWriter {
  private fonts: string[] = [
    `<font><sz val="11"/><color rgb="${DEFAULT_FONT_COLOR}"/><name val="${FONT_NAME}"/><family val="2"/></font>`,
  ]
  private fontIds = new Map<string, number>([[`11|${DEFAULT_FONT_COLOR}|0000`, 0]])
  private fills: string[] = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  ]
  private fillIds = new Map<string, number>()
  private borders: string[] = [
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
  ]
  private borderIds = new Map<string, number>()
  private xfs: string[] = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
  ]
  private xfIds = new Map<string, number>()
  private numFmtCodes = new Map<string, number>()
  private styleToXf = new Map<number, number>()

  xfFor(styleId: number | undefined, style: CellStyle): number {
    if (!styleId) return 0
    const cached = this.styleToXf.get(styleId)
    if (cached !== undefined) return cached
    const fontId = this.fontFor(style)
    const fillId = this.fillFor(style)
    const borderId = this.borderFor(style)
    const numFmtId = this.numFmtFor(style.numFmt)
    const align: string[] = []
    if (style.hAlign) align.push(`horizontal="${style.hAlign}"`)
    if (style.vAlign) align.push(`vertical="${style.vAlign === 'middle' ? 'center' : style.vAlign}"`)
    if (style.wrap) align.push('wrapText="1"')
    const key = [fontId, fillId, borderId, numFmtId, align.join(',')].join('|')
    let xf = this.xfIds.get(key)
    if (xf === undefined) {
      const attrs = [
        `numFmtId="${numFmtId}"`,
        `fontId="${fontId}"`,
        `fillId="${fillId}"`,
        `borderId="${borderId}"`,
        'xfId="0"',
        'applyFont="1"',
        'applyFill="1"',
        'applyBorder="1"',
        'applyNumberFormat="1"',
      ]
      if (align.length) {
        attrs.push('applyAlignment="1"')
        this.xfs.push(`<xf ${attrs.join(' ')}><alignment ${align.join(' ')}/></xf>`)
      } else {
        this.xfs.push(`<xf ${attrs.join(' ')}/>`)
      }
      xf = this.xfs.length - 1
      this.xfIds.set(key, xf)
    }
    this.styleToXf.set(styleId, xf)
    return xf
  }

  private fontFor(style: CellStyle): number {
    const size = style.fontSize ?? 11
    const color = argb(style.color) ?? DEFAULT_FONT_COLOR
    const key = `${size}|${color}|${style.bold ? 1 : 0}${style.italic ? 1 : 0}${style.underline ? 1 : 0}${style.strike ? 1 : 0}`
    const found = this.fontIds.get(key)
    if (found !== undefined) return found
    const parts = ['<font>']
    if (style.bold) parts.push('<b/>')
    if (style.italic) parts.push('<i/>')
    if (style.underline) parts.push('<u/>')
    if (style.strike) parts.push('<strike/>')
    parts.push(`<sz val="${size}"/>`)
    parts.push(`<color rgb="${color}"/>`)
    parts.push(`<name val="${FONT_NAME}"/>`)
    parts.push('<family val="2"/>')
    parts.push('</font>')
    this.fonts.push(parts.join(''))
    const id = this.fonts.length - 1
    this.fontIds.set(key, id)
    return id
  }

  private fillFor(style: CellStyle): number {
    const color = argb(style.bg)
    if (!color) return 0
    const found = this.fillIds.get(color)
    if (found !== undefined) return found
    this.fills.push(
      `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`,
    )
    const id = this.fills.length - 1
    this.fillIds.set(color, id)
    return id
  }

  private borderFor(style: CellStyle): number {
    const borders = style.borders
    if (!borders) return 0
    const sides = ['left', 'right', 'top', 'bottom'] as const
    const key = sides
      .map((side) => {
        const b = borders[side]
        return b && b.style !== 'none' ? `${side}:${b.style}:${b.color}` : ''
      })
      .join('|')
    if (!key.replace(/\|/g, '')) return 0
    const found = this.borderIds.get(key)
    if (found !== undefined) return found
    const xml: string[] = ['<border>']
    for (const side of sides) {
      const b = borders[side]
      if (b && b.style !== 'none') {
        xml.push(`<${side} style="${b.style}"><color rgb="${argb(b.color) ?? 'FFCBD5E1'}"/></${side}>`)
      } else {
        xml.push(`<${side}/>`)
      }
    }
    xml.push('<diagonal/>')
    xml.push('</border>')
    this.borders.push(xml.join(''))
    const id = this.borders.length - 1
    this.borderIds.set(key, id)
    return id
  }

  private numFmtFor(format: NumberFormatId | undefined): number {
    if (!format) return 0
    if (format === 'general') return 0
    if (format === 'text') return 49
    const code = NUMFMT[format]
    if (!code) return 0
    const found = this.numFmtCodes.get(code)
    if (found !== undefined) return found
    const id = 164 + this.numFmtCodes.size
    this.numFmtCodes.set(code, id)
    return id
  }

  xml(): string {
    const numFmts = [...this.numFmtCodes.entries()]
      .map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`)
      .join('')
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
${numFmts ? `<numFmts count="${this.numFmtCodes.size}">${numFmts}</numFmts>` : ''}
<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>
<fills count="${this.fills.length}">${this.fills.join('')}</fills>
<borders count="${this.borders.length}">${this.borders.join('')}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
<dxfs count="0"/>
<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>
</styleSheet>`
  }
}

function textToNumberFormat(numFmt: NumberFormatId | undefined): string | null {
  if (!numFmt) return null
  return NUMFMT[numFmt] ?? null
}

function cellXml(
  ref: string,
  cell: Cell,
  xf: number,
  value: { text: string; numeric: number | null; type: 'number' | 'string' | 'boolean' | 'error' | 'empty' },
): string {
  const attrs = [`r="${ref}"`]
  if (xf) attrs.push(`s="${xf}"`)
  const style = xf ? ' s="' + xf + '"' : ''

  if (cell.f !== undefined) {
    const formula = esc(cell.f)
    if (value.type === 'error') {
      return `<c r="${ref}"${style} t="e"><f>${formula}</f><v>${esc(value.text || '#ERROR!')}</v></c>`
    }
    if (value.type === 'number') {
      return `<c r="${ref}"${style}><f>${formula}</f><v>${value.numeric ?? 0}</v></c>`
    }
    if (value.type === 'boolean') {
      return `<c r="${ref}"${style} t="b"><f>${formula}</f><v>${value.text === 'TRUE' ? 1 : 0}</v></c>`
    }
    return `<c r="${ref}"${style} t="str"><f>${formula}</f><v>${esc(value.text)}</v></c>`
  }

  if (value.type === 'empty') {
    return `<c r="${ref}"${style}/>`
  }
  if (value.type === 'number') {
    return `<c r="${ref}"${style}><v>${value.numeric ?? 0}</v></c>`
  }
  if (value.type === 'boolean') {
    return `<c r="${ref}"${style} t="b"><v>${value.text === 'TRUE' ? 1 : 0}</v></c>`
  }
  if (value.type === 'error') {
    return `<c r="${ref}"${style} t="e"><v>${esc(value.text || '#ERROR!')}</v></c>`
  }
  return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${esc(
    value.text,
  )}</t></is></c>`
}

function buildSheetXml(
  model: EditorModel,
  sheetIndex: number,
  sheet: ReturnType<EditorModel['workbook']['sheetById']> & {},
  styles: StyleWriter,
): string {
  const bounds = sheet.usedBounds()
  const maxRow = Math.max(0, bounds.maxRow)
  const maxCol = Math.max(0, bounds.maxCol)

  const byRow = new Map<number, Array<{ c: number; cell: Cell }>>()
  for (const [k, cell] of sheet.cells) {
    const r = Math.floor(k / MAX_COLS)
    const c = k % MAX_COLS
    let arr = byRow.get(r)
    if (!arr) {
      arr = []
      byRow.set(r, arr)
    }
    arr.push({ c, cell })
  }
  for (const [r] of sheet.rowAxis.overrides) {
    if (!byRow.has(r)) byRow.set(r, [])
  }
  for (const r of sheet.manualHiddenRows) {
    if (!byRow.has(r)) byRow.set(r, [])
  }

  const rowXml: string[] = []
  const rowIndices = [...byRow.keys()].sort((a, b) => a - b)
  for (const r of rowIndices) {
    const cells = (byRow.get(r) ?? []).sort((a, b) => a.c - b.c)
    const height = sheet.rowAxis.hasCustom(r) ? sheet.rowAxis.size(r) * 0.75 : null
    const rowAttrs = [`r="${r + 1}"`]
    if (height) {
      rowAttrs.push(`ht="${height.toFixed(2)}"`, 'customHeight="1"')
    }
    if (sheet.manualHiddenRows.has(r)) rowAttrs.push('hidden="1"')
    if (!cells.length) {
      rowXml.push(`<row ${rowAttrs.join(' ')}/>`)
      continue
    }
    const cellXmls: string[] = []
    for (const { c, cell } of cells) {
      const style = model.workbook.styles.get(cell.s)
      const xf = styles.xfFor(cell.s, style)
      const computed = cell.f !== undefined ? model.computedCell(sheet, r, c) : null
      let value: { text: string; numeric: number | null; type: 'number' | 'string' | 'boolean' | 'error' | 'empty' }
      if (computed) {
        if (computed.error) {
          value = { text: computed.error, numeric: null, type: 'error' }
        } else if (typeof computed.value === 'number') {
          value = { text: String(computed.value), numeric: computed.value, type: 'number' }
        } else if (typeof computed.value === 'boolean') {
          value = { text: computed.value ? 'TRUE' : 'FALSE', numeric: null, type: 'boolean' }
        } else if (computed.value === null || computed.value === undefined) {
          value = { text: '', numeric: null, type: 'empty' }
        } else {
          value = { text: String(computed.value), numeric: null, type: 'string' }
        }
        if (value.type === 'empty') {
          cellXmls.push(`<c r="${colLabel(c)}${r + 1}"${xf ? ` s="${xf}"` : ''}><f>${esc(cell.f ?? '')}</f></c>`)
          continue
        }
      } else if (typeof cell.v === 'number') {
        value = Number.isFinite(cell.v)
          ? { text: String(cell.v), numeric: cell.v, type: 'number' }
          : { text: '#NUM!', numeric: null, type: 'error' }
      } else if (typeof cell.v === 'boolean') {
        value = { text: cell.v ? 'TRUE' : 'FALSE', numeric: null, type: 'boolean' }
      } else if (cell.v === null || cell.v === undefined) {
        value = { text: '', numeric: null, type: 'empty' }
      } else {
        value = { text: String(cell.v), numeric: null, type: 'string' }
      }
      cellXmls.push(cellXml(`${colLabel(c)}${r + 1}`, cell, xf, value))
    }
    rowXml.push(`<row ${rowAttrs.join(' ')}>${cellXmls.join('')}</row>`)
  }

  const cols: string[] = []
  const hiddenCols = new Set<number>()
  for (const [c, width] of sheet.colAxis.overridesIn()) {
    const w = Math.max(1, (width - 5) / 7.5)
    const hidden = sheet.manualHiddenCols.has(c) ? ' hidden="1"' : ''
    cols.push(`<col min="${c + 1}" max="${c + 1}" width="${w.toFixed(2)}" customWidth="1"${hidden}/>`)
    hiddenCols.add(c)
  }
  for (const c of sheet.manualHiddenCols) {
    if (hiddenCols.has(c)) continue
    cols.push(`<col min="${c + 1}" max="${c + 1}" hidden="1"/>`)
  }

  const merges = sheet.merges
    .map((m) => `<mergeCell ref="${colLabel(m.c1)}${m.r1 + 1}:${colLabel(m.c2)}${m.r2 + 1}"/>`)
    .join('')

  const pane =
    sheet.freezeRows || sheet.freezeCols
      ? `<pane xSplit="${sheet.freezeCols}" ySplit="${sheet.freezeRows}" topLeftCell="${colLabel(
          sheet.freezeCols,
        )}${sheet.freezeRows + 1}" activePane="${
          sheet.freezeRows && sheet.freezeCols
            ? 'bottomRight'
            : sheet.freezeRows
              ? 'bottomLeft'
              : 'topRight'
        }" state="frozen"/>`
      : ''

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="A1:${colLabel(maxCol)}${maxRow + 1}"/>
<sheetViews><sheetView${sheetIndex === 0 ? ' tabSelected="1"' : ''} workbookViewId="0" showGridLines="1">${pane}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="19.5" defaultColWidth="13.2"/>
${cols.length ? `<cols>${cols.join('')}</cols>` : ''}
<sheetData>${rowXml.join('')}</sheetData>
${merges ? `<mergeCells count="${sheet.merges.length}">${merges}</mergeCells>` : ''}
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>`
}

/** 导出为 xlsx（支持公式、格式、合并、列宽行高、冻结） */
export function exportXlsx(model: EditorModel): Uint8Array {
  const workbook = model.workbook
  const styles = new StyleWriter()
  const files: Record<string, Uint8Array> = {}
  const sheetEntries = workbook.sheets.map((sheet, index) => ({
    sheet,
    index,
    xml: buildSheetXml(model, index, sheet, styles),
  }))

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheetEntries
  .map(
    (s) =>
      `<Override PartName="/xl/worksheets/sheet${s.index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  )
  .join('')}
</Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheetEntries
  .map(
    (s) =>
      `<Relationship Id="rId${s.index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${s.index + 1}.xml"/>`,
  )
  .join('')}
<Relationship Id="rId${sheetEntries.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
${sheetEntries
  .map(
    (s) =>
      `<sheet name="${esc(s.sheet.name)}" sheetId="${s.index + 1}" r:id="rId${s.index + 1}"/>`,
  )
  .join('')}
</sheets>
<calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`

  files['[Content_Types].xml'] = strToU8(contentTypes)
  files['_rels/.rels'] = strToU8(rootRels)
  files['xl/workbook.xml'] = strToU8(workbookXml)
  files['xl/_rels/workbook.xml.rels'] = strToU8(workbookRels)
  files['xl/styles.xml'] = strToU8(styles.xml())
  for (const entry of sheetEntries) {
    files[`xl/worksheets/sheet${entry.index + 1}.xml`] = strToU8(entry.xml)
  }
  return zipSync(files, { level: 6 })
}

// ---------------------------------------------------------------------------
// 导入
// ---------------------------------------------------------------------------

export interface XlsxSheetInfo {
  name: string
  rows: number
  cols: number
}

export interface ParsedXlsx {
  workbook: ReturnType<typeof workbookFromColumnar>
  sheets: XlsxSheetInfo[]
}

const READ_OPTIONS: XLSX.ParsingOptions = {
  type: 'array',
  cellFormula: true,
  cellDates: false,
  // 字体 / 填充 / 边框 / 数字格式全部由 readXlsxExtras 解析。
  // cellStyles 仍必须打开：SheetJS 只有在打开它时才会保留「只有公式、没有缓存值」
  // 的单元格（否则整格丢失），代价约 0.2s/60 万格。
  cellStyles: true,
  cellText: false,
}

interface SheetSizes {
  colWidths: Array<[number, number]>
  rowHeights: Array<[number, number]>
  hiddenCols: number[]
  hiddenRows: number[]
}

/**
 * SheetJS 在 cellStyles 打开时已经解析了 `<cols>` / `<row ht hidden>`；
 * 复用它们可以省掉一遍整表 XML 扫描。列宽换成像素的公式与旧扫描保持一致。
 */
function sizesFromSheet(ws: XLSX.WorkSheet): SheetSizes {
  const colWidths: Array<[number, number]> = []
  const hiddenCols: number[] = []
  const rows: Array<[number, number]> = []
  const hiddenRows: number[] = []
  const cols = ws['!cols'] as Array<XLSX.ColInfo | undefined> | undefined
  if (cols) {
    for (let c = 0; c < cols.length; c++) {
      const info = cols[c] as unknown as { width?: number; wpx?: number; hidden?: boolean } | undefined
      if (!info) continue
      const width =
        typeof info.width === 'number'
          ? info.width
          : typeof info.wpx === 'number'
            ? (info.wpx - 5) / 7.5
            : undefined
      if (typeof width === 'number' && width > 0) colWidths.push([c, width * 7.5 + 5])
      if (info.hidden) hiddenCols.push(c)
    }
  }
  const rowInfos = ws['!rows'] as Array<XLSX.RowInfo | undefined> | undefined
  if (rowInfos) {
    for (let r = 0; r < rowInfos.length; r++) {
      const info = rowInfos[r] as unknown as
        | { hpt?: number; hpx?: number; hidden?: boolean }
        | undefined
      if (!info) continue
      const hpt =
        typeof info.hpt === 'number'
          ? info.hpt
          : typeof info.hpx === 'number'
            ? (info.hpx * 72) / 96
            : undefined
      if (typeof hpt === 'number' && hpt > 0) rows.push([r, (hpt * 96) / 72])
      if (info.hidden) hiddenRows.push(r)
    }
  }
  return { colWidths, rowHeights: rows, hiddenCols, hiddenRows }
}

export interface ColumnarParseProgress {
  sheet: string
  /** 0..1（整个工作簿，不只是当前表） */
  ratio: number
}

/**
 * 把 xlsx 解析成列式传输格式（Worker 内使用）。
 * `sheetNames` 有值时只解析这些工作表：先重新打包一个最小 xlsx 再交给 SheetJS，
 * 样式扫描也只解压选中的表。
 */
export function parseXlsxColumnar(
  data: ArrayBuffer | Uint8Array,
  sheetNames?: string[],
  onProgress?: (progress: ColumnarParseProgress) => void,
): ColumnarWorkbookData {
  const raw = data instanceof Uint8Array ? data : new Uint8Array(data)
  const names = sheetNames?.length ? new Set(sheetNames) : null

  let wb: XLSX.WorkBook | null = null
  let extras: Map<string, SheetExtras> = new Map()
  let limited = false
  if (names && isZipFile(raw)) {
    const parts = readWorkbookParts(raw)
    const selectedCount = parts
      ? parts.sheets.reduce((count, sheet) => count + (names.has(sheet.name) ? 1 : 0), 0)
      : 0
    // 全部工作表都选中时无需重新打包，直接解析原文件（少一次解压 + 压缩）
    if (parts && selectedCount > 0 && selectedCount < parts.sheets.length) {
      const subset = buildWorkbookSubset(raw, names)
      if (subset) {
        try {
          const candidate = XLSX.read(subset, READ_OPTIONS)
          if (candidate.SheetNames.length) {
            wb = candidate
            extras = readXlsxExtras(raw, { names: [...names], scanSizes: false })
            limited = true
          }
        } catch {
          wb = null
        }
      }
    }
  }
  if (!wb) {
    wb = XLSX.read(raw, READ_OPTIONS)
    extras = readXlsxExtras(raw, { scanSizes: false })
  }

  const registry = new StyleRegistry()
  const styleCache = new Map<NumberFormatId, number>()
  const styleIdFor = (fmt: NumberFormatId | undefined): number | undefined => {
    if (!fmt) return undefined
    const found = styleCache.get(fmt)
    if (found !== undefined) return found
    const id = registry.intern({ numFmt: fmt })
    styleCache.set(fmt, id)
    return id
  }
  /** 调色板下标 → 工作簿样式 id（每个调色板只 intern 一次） */
  let paletteIds: number[] | null = null
  const paletteIdFor = (palette: CellStyle[], index: number): number => {
    if (!paletteIds) paletteIds = palette.map((style) => registry.intern(style))
    return paletteIds[index] ?? 0
  }
  const overrideCache = new Map<string, number>()
  const paletteIdWithFmt = (
    extrasForSheet: SheetExtras,
    styleIndex: number,
    numFmt: NumberFormatId,
  ): number => {
    const base = extrasForSheet.palette[styleIndex]
    if (base.numFmt) return paletteIdFor(extrasForSheet.palette, styleIndex)
    const key = styleIndex + '|' + numFmt
    const found = overrideCache.get(key)
    if (found !== undefined) return found
    const id = registry.intern({ ...base, numFmt })
    overrideCache.set(key, id)
    return id
  }

  const targetNames = names
    ? wb.SheetNames.filter((name) => names.has(name))
    : wb.SheetNames
  const totalSheets = Math.max(1, targetNames.length)
  const sheets: ColumnarSheetData[] = []
  let ordinal = 0

  for (let sheetIndex = 0; sheetIndex < wb.SheetNames.length; sheetIndex++) {
    const name = wb.SheetNames[sheetIndex]
    if (names && !names.has(name)) continue
    const ws = wb.Sheets[name] as XLSX.WorkSheet | undefined
    const extrasForSheet =
      extras.get(name) ?? (limited ? undefined : extras.get(`__index__${sheetIndex}`))
    ordinal += 1
    const baseRatio = (ordinal - 1) / totalSheets
    const report = (ratio: number) => {
      if (!onProgress) return
      onProgress({
        sheet: name,
        ratio: Math.min(0.999, baseRatio + Math.max(0, Math.min(1, ratio)) / totalSheets),
      })
    }
    report(0)
    if (!ws) {
      sheets.push(emptyColumnarSheet(name, extrasForSheet))
      continue
    }

    const sizes = sizesFromSheet(ws)
    const rows: number[] = []
    const cols: number[] = []
    const tags: number[] = []
    const valueIds: number[] = []
    const numbers: number[] = []
    const strings: string[] = []
    const stringIds = new Map<string, number>()
    const formulas: string[] = []
    const formulaIds: number[] = []
    const formulaLookup = new Map<string, number>()
    const styleIds: number[] = []
    const seen = new Set<number>()
    let maxRow = -1
    let maxCol = -1
    let parsed = 0

    let refRows = 0
    let refCols = 0
    const ref = ws['!ref']
    if (ref) {
      try {
        const range = XLSX.utils.decode_range(ref)
        refRows = Math.max(0, range.e.r - range.s.r + 1)
        refCols = Math.max(0, range.e.c - range.s.c + 1)
      } catch {
        // ignore
      }
    }
    const progressRows = Math.max(1, refRows)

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

    for (const key in ws) {
      if (key.charCodeAt(0) === 33) continue
      const pos = parseA1Ref(key)
      if (!pos) continue
      const { r, c } = pos
      if (r >= MAX_ROWS || c >= MAX_COLS) continue
      const src = ws[key] as XLSX.CellObject | undefined
      if (!src || src.t === undefined) continue

      let tag = 0
      let valueId = -1
      let formulaId = -1
      let numFmt = mapExcelNumberFormat(src.z as string | undefined)
      const formula = typeof src.f === 'string' && src.f.length ? src.f.replace(/^=/, '') : ''

      if (formula) {
        formulaId = internFormula(formula)
        // 保留文件里的缓存结果：公式引擎后台同步完成前先用它显示
        const cached = src.v
        if (typeof cached === 'number') {
          tag = 1
          valueId = numbers.length
          numbers.push(cached)
        } else if (typeof cached === 'boolean') {
          tag = 3
          valueId = cached ? 1 : 0
        } else if (typeof cached === 'string') {
          tag = 2
          valueId = internString(cached)
        }
      } else if (src.t === 'n') {
        const value = typeof src.v === 'number' ? src.v : Number(src.v)
        if (Number.isFinite(value)) {
          tag = 1
          valueId = numbers.length
          numbers.push(value)
        } else {
          tag = 2
          valueId = internString(String(src.w ?? ''))
        }
      } else if (src.t === 'b') {
        tag = 3
        valueId = src.v ? 1 : 0
      } else if (src.t === 'd') {
        const date = src.v instanceof Date ? src.v : new Date(String(src.v))
        if (!Number.isNaN(date.getTime())) {
          tag = 1
          valueId = numbers.length
          numbers.push(dateToSerial(date))
          if (!numFmt) numFmt = 'date'
        }
      } else if (src.t === 'e') {
        const text = String(src.w ?? src.v ?? '#ERROR!')
        tag = 2
        valueId = internString(text)
      } else {
        const text = src.v !== undefined && src.v !== null ? String(src.v) : ''
        if (text !== '') {
          tag = 2
          valueId = internString(text)
        }
      }

      const cellKey = r * MAX_COLS + c
      const styleIndex = extrasForSheet?.styleIds.get(cellKey)
      let styleId: number | undefined
      if (styleIndex !== undefined && extrasForSheet) {
        styleId =
          numFmt && !extrasForSheet.palette[styleIndex]?.numFmt
            ? paletteIdWithFmt(extrasForSheet, styleIndex, numFmt)
            : paletteIdFor(extrasForSheet.palette, styleIndex)
      } else {
        styleId = styleIdFor(numFmt)
      }
      if (tag === 0 && formulaId < 0 && styleId === undefined) continue

      seen.add(cellKey)
      rows.push(r)
      cols.push(c)
      tags.push(tag)
      valueIds.push(valueId)
      formulaIds.push(formulaId)
      styleIds.push(styleId ?? -1)
      if (r > maxRow) maxRow = r
      if (c > maxCol) maxCol = c
      parsed += 1
      if ((parsed & 4095) === 0) report(r / progressRows)
    }

    // 只有样式、没有值的单元格（例如整块填色）也要保留
    if (extrasForSheet && extrasForSheet.styleIds.size > seen.size) {
      for (const [cellKey, styleIndex] of extrasForSheet.styleIds) {
        if (seen.has(cellKey)) continue
        const r = Math.floor(cellKey / MAX_COLS)
        const c = cellKey % MAX_COLS
        rows.push(r)
        cols.push(c)
        tags.push(0)
        valueIds.push(-1)
        formulaIds.push(-1)
        styleIds.push(paletteIdFor(extrasForSheet.palette, styleIndex))
        if (r > maxRow) maxRow = r
        if (c > maxCol) maxCol = c
      }
    }

    const merges: Array<[number, number, number, number]> = []
    for (const merge of ws['!merges'] ?? []) {
      if (merge.e.r >= merge.s.r && merge.e.c >= merge.s.c) {
        merges.push([merge.s.r, merge.s.c, merge.e.r, merge.e.c])
      }
    }

    sheets.push({
      name,
      freezeRows: extrasForSheet?.freezeRows ?? 0,
      freezeCols: extrasForSheet?.freezeCols ?? 0,
      rowCount: Math.max(refRows, maxRow + 1),
      colCount: Math.max(refCols, maxCol + 1),
      cellCount: rows.length,
      rows: Int32Array.from(rows),
      cols: Int32Array.from(cols),
      tags: Uint8Array.from(tags),
      valueIds: Int32Array.from(valueIds),
      numbers: Float64Array.from(numbers),
      strings,
      formulaIds: Int32Array.from(formulaIds),
      formulas,
      styleIds: Int32Array.from(styleIds),
      merges,
      colWidths: sizes.colWidths.length ? sizes.colWidths : (extrasForSheet?.colWidths ?? []),
      rowHeights: sizes.rowHeights.length ? sizes.rowHeights : (extrasForSheet?.rowHeights ?? []),
      hiddenRows: sizes.hiddenRows.length ? sizes.hiddenRows : (extrasForSheet?.hiddenRows ?? []),
      hiddenCols: sizes.hiddenCols.length ? sizes.hiddenCols : (extrasForSheet?.hiddenCols ?? []),
    })
    report(1)
  }

  onProgress?.({ sheet: '', ratio: 1 })
  if (names && !sheets.length) throw new Error('没有可导入的工作表')
  return { version: 1, styles: registry.toJSON(), sheets }
}

function emptyColumnarSheet(name: string, extras: SheetExtras | undefined): ColumnarSheetData {
  return {
    name,
    freezeRows: extras?.freezeRows ?? 0,
    freezeCols: extras?.freezeCols ?? 0,
    rowCount: 0,
    colCount: 0,
    cellCount: 0,
    rows: new Int32Array(0),
    cols: new Int32Array(0),
    tags: new Uint8Array(0),
    valueIds: new Int32Array(0),
    numbers: new Float64Array(0),
    strings: [],
    formulaIds: new Int32Array(0),
    formulas: [],
    styleIds: new Int32Array(0),
    merges: [],
    colWidths: extras?.colWidths ?? [],
    rowHeights: extras?.rowHeights ?? [],
    hiddenRows: extras?.hiddenRows ?? [],
    hiddenCols: extras?.hiddenCols ?? [],
  }
}

/** 解析 xlsx，返回完整工作簿与各工作表概要（导入前选择用） */
export function parseXlsx(data: ArrayBuffer | Uint8Array): ParsedXlsx {
  const parsed = parseXlsxColumnar(data)
  return {
    workbook: workbookFromColumnar(parsed),
    sheets: parsed.sheets.map(({ name, rowCount, colCount }) => ({ name, rows: rowCount, cols: colCount })),
  }
}

/**
 * 导入 xlsx。`sheetNames` 为空 / 省略时导入全部工作表；
 * 传入名称列表时只解析并保留选中的工作表。
 */
export function importXlsx(data: ArrayBuffer | Uint8Array, sheetNames?: string[]): ReturnType<typeof workbookFromColumnar> {
  const parsed = parseXlsxColumnar(data, sheetNames)
  return workbookFromColumnar(parsed)
}

export { textToNumberFormat }
