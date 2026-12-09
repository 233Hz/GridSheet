import { strToU8, zipSync } from 'fflate'
import * as XLSX from 'xlsx'
import type { EditorModel } from '../core/model'
import { Workbook } from '../core/workbook'
import { colLabel, MAX_COLS, MAX_ROWS, parseA1Ref } from '../core/types'
import type { Cell, CellStyle, NumberFormatId } from '../core/types'
import { dateToSerial, mapExcelNumberFormat } from '../core/format'
import { readXlsxExtras } from './xlsxStyles'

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

  const rowXml: string[] = []
  const rowIndices = [...byRow.keys()].sort((a, b) => a - b)
  for (const r of rowIndices) {
    const cells = (byRow.get(r) ?? []).sort((a, b) => a.c - b.c)
    const height = sheet.rowAxis.hasCustom(r) ? sheet.rowAxis.size(r) * 0.75 : null
    const rowAttrs = [`r="${r + 1}"`]
    if (height) {
      rowAttrs.push(`ht="${height.toFixed(2)}"`, 'customHeight="1"')
    }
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
  for (const [c, width] of sheet.colAxis.overridesIn()) {
    const w = Math.max(1, (width - 5) / 7.5)
    cols.push(`<col min="${c + 1}" max="${c + 1}" width="${w.toFixed(2)}" customWidth="1"/>`)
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
  workbook: Workbook
  sheets: XlsxSheetInfo[]
}

function sheetInfos(wb: XLSX.WorkBook, workbook: Workbook): XlsxSheetInfo[] {
  return workbook.sheets.map((sheet, index) => {
    const ws = wb.Sheets[wb.SheetNames[index]] as XLSX.WorkSheet | undefined
    const ref = ws?.['!ref']
    if (!ref) return { name: sheet.name, rows: 0, cols: 0 }
    try {
      const range = XLSX.utils.decode_range(ref)
      return {
        name: sheet.name,
        rows: Math.max(0, range.e.r - range.s.r + 1),
        cols: Math.max(0, range.e.c - range.s.c + 1),
      }
    } catch {
      return { name: sheet.name, rows: 0, cols: 0 }
    }
  })
}

/** 解析 xlsx，返回完整工作簿与各工作表概要（导入前选择用） */
export function parseXlsx(data: ArrayBuffer | Uint8Array): ParsedXlsx {
  // 字体 / 填充 / 边框 / 数字格式全部由 readXlsxExtras 解析。
  // cellStyles 仍必须打开：SheetJS 只有在打开它时才会保留「只有公式、没有缓存值」
  // 的单元格（否则整格丢失），代价约 0.2s/60 万格。
  const wb = XLSX.read(data, {
    type: 'array',
    cellFormula: true,
    cellDates: false,
    cellStyles: true,
    cellText: false,
  })
  const worksheetExtras = readXlsxExtras(data)
  const workbook = new Workbook(false)
  const styleCache = new Map<string, number>()
  const styleIdFor = (fmt: NumberFormatId | undefined): number | undefined => {
    if (!fmt) return undefined
    const found = styleCache.get(fmt)
    if (found !== undefined) return found
    const id = workbook.styles.intern({ numFmt: fmt })
    styleCache.set(fmt, id)
    return id
  }
  /** 调色板下标 → 工作簿样式 id（每个工作簿只 intern 一次，避免逐格拼样式字符串） */
  let paletteIds: number[] | null = null
  const paletteIdFor = (palette: CellStyle[], index: number): number => {
    if (!paletteIds) paletteIds = palette.map((style) => workbook.styles.intern(style))
    return paletteIds[index] ?? 0
  }

  for (let sheetIndex = 0; sheetIndex < wb.SheetNames.length; sheetIndex++) {
    const name = wb.SheetNames[sheetIndex]
    const ws = wb.Sheets[name] as XLSX.WorkSheet
    const sheet = workbook.addSheet(name)
    const extras = worksheetExtras.get(name) ?? worksheetExtras.get(`__index__${sheetIndex}`)
    if (extras) {
      sheet.freezeRows = extras.freezeRows
      sheet.freezeCols = extras.freezeCols
    }
    if (!ws) continue

    for (const key in ws) {
      // 跳过 !ref / !merges / !cols / !rows 等元数据
      if (key.charCodeAt(0) === 33) continue
      const ref = parseA1Ref(key)
      if (!ref) continue
      const { r, c } = ref
      if (r >= MAX_ROWS || c >= MAX_COLS) continue
      const src = ws[key] as XLSX.CellObject | undefined
      if (!src || src.t === undefined) continue

      const cell: Cell = {}
      let formula: string | undefined
      if (typeof src.f === 'string' && src.f.length) formula = src.f.replace(/^=/, '')
      let numFmt = mapExcelNumberFormat(src.z as string | undefined)

      if (formula) {
        cell.f = formula
        // 保留文件里的缓存结果：公式引擎后台同步完成前先用它显示
        const cached = src.v
        if (typeof cached === 'number') cell.v = cached
        else if (typeof cached === 'string' || typeof cached === 'boolean') cell.v = cached
      } else if (src.t === 'n') {
        const v = typeof src.v === 'number' ? src.v : Number(src.v)
        if (Number.isFinite(v)) cell.v = v
        else cell.v = String(src.w ?? '')
      } else if (src.t === 'b') {
        cell.v = Boolean(src.v)
      } else if (src.t === 'd') {
        const date = src.v instanceof Date ? src.v : new Date(String(src.v))
        if (!Number.isNaN(date.getTime())) {
          cell.v = dateToSerial(date)
          if (!numFmt) numFmt = 'date'
        }
      } else if (src.t === 'e') {
        cell.v = String(src.w ?? src.v ?? '#ERROR!')
      } else {
        cell.v = src.v !== undefined && src.v !== null ? String(src.v) : ''
        if (cell.v === '') delete cell.v
      }

      const styleIndex = extras?.styleIds.get(key)
      if (styleIndex !== undefined && extras) {
        const base = extras.palette[styleIndex]
        // 调色板里缺数字格式时用 SheetJS 的 z 兜底（少见）
        cell.s =
          numFmt && !base.numFmt
            ? workbook.styles.intern({ ...base, numFmt })
            : paletteIdFor(extras.palette, styleIndex)
      } else {
        const sid = styleIdFor(numFmt)
        if (sid !== undefined) cell.s = sid
      }
      if (cell.v === undefined && cell.f === undefined && cell.s === undefined) continue
      sheet.loadCell(r, c, cell)
    }

    // 只有样式、没有值的单元格（例如整块填色）也要保留
    if (extras) {
      for (const [ref, styleIndex] of extras.styleIds) {
        const pos = parseA1Ref(ref)
        if (!pos || pos.r >= MAX_ROWS || pos.c >= MAX_COLS) continue
        if (sheet.has(pos.r, pos.c)) continue
        sheet.setRaw(pos.r, pos.c, { s: paletteIdFor(extras.palette, styleIndex) })
      }
    }

    const merges = ws['!merges'] ?? []
    if (merges.length) {
      sheet.setMerges(
        merges
          .filter((m) => m.e.r >= m.s.r && m.e.c >= m.s.c)
          .map((m) => ({ r1: m.s.r, c1: m.s.c, r2: m.e.r, c2: m.e.c })),
      )
    }

    // 列宽 / 行高 / 隐藏行由 readXlsxExtras 的同一次扫描提供（SheetJS 需要在
    // cellStyles 打开时才给 !cols / !rows，这里不再依赖它）
    if (extras) {
      for (const [c, px] of extras.colWidths) sheet.colAxis.setSize(c, px)
      for (const [r, px] of extras.rowHeights) sheet.rowAxis.setSize(r, px)
    }
  }

  if (!workbook.sheets.length) workbook.addSheet()
  return { workbook, sheets: sheetInfos(wb, workbook) }
}

/**
 * 导入 xlsx。`sheetNames` 为空 / 省略时导入全部工作表；
 * 传入名称列表时只保留选中的工作表。
 */
export function importXlsx(data: ArrayBuffer | Uint8Array, sheetNames?: string[]): Workbook {
  const { workbook } = parseXlsx(data)
  if (sheetNames?.length) workbook.retainSheets(sheetNames)
  return workbook
}

export { textToNumberFormat }
