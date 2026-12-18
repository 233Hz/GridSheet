import { strFromU8, unzipSync } from 'fflate'
import type { BorderSide, BorderStyle, Borders, CellStyle } from '../core/types'
import { key, MAX_COLS, MAX_ROWS } from '../core/types'
import { mapExcelNumberFormat } from '../core/format'
import { readWorkbookParts } from './xlsxZip'

/**
 * 轻量 xlsx 样式读取器。
 *
 * SheetJS 社区版只解析值/公式，不解析字体、填充、边框。
 * 这里直接用 fflate 解包后读取 styles.xml 与各 sheet 的 `s` 属性，
 * 把 Excel 样式映射成我们自己的 CellStyle，实现「导出后再导入」不丢格式。
 */

export interface SheetExtras {
  /** 单元格数字键（row * MAX_COLS + col）→ 样式调色板下标 */
  styleIds: Map<number, number>
  /** 工作簿级样式调色板，下标即 styleIds 的值（对象在单元格之间共享） */
  palette: CellStyle[]
  /** 列宽（列序号, 像素） */
  colWidths: Array<[number, number]>
  /** 行高（行序号, 像素） */
  rowHeights: Array<[number, number]>
  /** 隐藏列 / 行 */
  hiddenCols: number[]
  hiddenRows: number[]
  freezeRows: number
  freezeCols: number
}

const THEME_COLORS = [
  'FFFFFF',
  '000000',
  'E7E6E6',
  '44546A',
  '4472C4',
  'ED7D31',
  'A5A5A5',
  'FFC000',
  '5B9BD5',
  '70AD47',
  '0563C1',
  '954F72',
]

const BUILTIN_NUMFMT: Record<number, string> = {
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  14: 'm/d/yy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yy h:mm',
  37: '#,##0 ;(#,##0)',
  38: '#,##0 ;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;[Red](#,##0.00)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mmss.0',
  48: '##0.0E+0',
  49: '@',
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

function numAttr(tag: string | undefined, name: string): number | null {
  const raw = attr(tag, name)
  if (raw === null || raw === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

function applyTint(hex: string, tint: number): string {
  if (!tint) return hex
  const channels = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const out = channels.map((c) => {
    const value = tint > 0 ? c + (255 - c) * tint : c * (1 + tint)
    return Math.max(0, Math.min(255, Math.round(value)))
  })
  return out.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()
}

/** 旧式 64 色调色板（indexedColors 默认值），xlsx 常以 indexed 引用边框 / 字体 / 填充颜色 */
const INDEXED_COLORS = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
]

function parseColor(tag: string | undefined): string | undefined {
  if (!tag) return undefined
  const rgb = attr(tag, 'rgb')
  if (rgb) {
    const hex = rgb.length >= 6 ? rgb.slice(-6) : rgb
    if (/^[0-9a-fA-F]{6}$/.test(hex)) return '#' + hex.toUpperCase()
  }
  const theme = numAttr(tag, 'theme')
  if (theme !== null && THEME_COLORS[theme]) {
    return '#' + applyTint(THEME_COLORS[theme], numAttr(tag, 'tint') ?? 0)
  }
  const indexed = numAttr(tag, 'indexed')
  if (indexed !== null && indexed >= 0 && indexed < INDEXED_COLORS.length) {
    return '#' + INDEXED_COLORS[indexed]
  }
  return undefined
}

function tagBlock(xml: string, name: string): string {
  const match = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`).exec(xml)
  return match ? match[1] : ''
}

interface ParsedFont {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  size?: number
  color?: string
  name?: string
}

function parseFont(xml: string): ParsedFont {
  const font: ParsedFont = {}
  if (/<b\b/.test(xml) && !/<b\b[^>]*val="(?:0|false)"/.test(xml)) font.bold = true
  if (/<i\b/.test(xml) && !/<i\b[^>]*val="(?:0|false)"/.test(xml)) font.italic = true
  if (/<u\b/.test(xml) && !/<u\b[^>]*val="none"/.test(xml)) font.underline = true
  if (/<strike\b/.test(xml) && !/<strike\b[^>]*val="(?:0|false)"/.test(xml)) font.strike = true
  const sz = /<sz\b[^>]*\/>/.exec(xml)?.[0]
  const size = numAttr(sz, 'val')
  if (size !== null && size > 0) font.size = size
  const color = /<color\b[^>]*\/>/.exec(xml)?.[0]
  const parsedColor = parseColor(color)
  if (parsedColor) font.color = parsedColor
  const nameTag = /<name\b[^>]*\/>/.exec(xml)?.[0]
  const name = attr(nameTag, 'val')
  if (name) font.name = name
  return font
}

function parseFill(xml: string): string | undefined {
  const pattern = /<patternFill\b[^>]*>/.exec(xml)?.[0]
  if (!pattern) return undefined
  const type = attr(pattern, 'patternType')
  if (type !== 'solid') return undefined
  const fg = /<fgColor\b[^>]*\/>/.exec(xml)?.[0]
  return parseColor(fg)
}

function mapBorderStyle(style: string): BorderStyle {
  switch (style) {
    case 'hair':
      return 'hair'
    case 'medium':
      return 'medium'
    case 'thick':
      return 'thick'
    case 'double':
      return 'double'
    case 'dashed':
      return 'dashed'
    case 'dotted':
      return 'dotted'
    case 'mediumDashed':
    case 'mediumDashDot':
    case 'mediumDashDotDot':
      return 'mediumDashed'
    case 'dashDot':
    case 'slantDashDot':
      return 'dashDot'
    case 'dashDotDot':
      return 'dashDotDot'
    default:
      return 'thin'
  }
}

function parseBorders(xml: string): Borders | undefined {
  const borders: Borders = {}
  const sides: Array<'left' | 'right' | 'top' | 'bottom'> = ['left', 'right', 'top', 'bottom']
  let found = false
  for (const side of sides) {
    const open = new RegExp(`<${side}\\b([^>]*)>`).exec(xml)
    if (!open) continue
    const style = attr(open[0], 'style')
    if (!style || style === 'none') continue
    const innerMatch = new RegExp(`<${side}\\b[^>]*>([\\s\\S]*?)<\\/${side}>`).exec(xml)
    const colorTag = innerMatch ? /<color\b[^>]*\/>/.exec(innerMatch[1])?.[0] : undefined
    const border: BorderSide = {
      style: mapBorderStyle(style),
      color: parseColor(colorTag) ?? '#000000',
    }
    borders[side] = border
    found = true
  }
  return found ? borders : undefined
}

interface ParsedXf {
  numFmtId: number
  fontId: number
  fillId: number
  borderId: number
  hAlign?: 'left' | 'center' | 'right'
  vAlign?: 'top' | 'middle' | 'bottom'
  wrap?: boolean
}

function parseXfs(xml: string): ParsedXf[] {
  const block = tagBlock(xml, 'cellXfs')
  if (!block) return []
  const out: ParsedXf[] = []
  const re = /<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(block))) {
    const attrs = match[1]
    const inner = match[2] ?? ''
    const alignTag = /<alignment\b[^>]*\/?>/.exec(inner)?.[0]
    let hAlign: ParsedXf['hAlign']
    let vAlign: ParsedXf['vAlign']
    const horizontal = attr(alignTag, 'horizontal')
    if (horizontal === 'left' || horizontal === 'center' || horizontal === 'right') hAlign = horizontal
    const vertical = attr(alignTag, 'vertical')
    if (vertical === 'top') vAlign = 'top'
    else if (vertical === 'center') vAlign = 'middle'
    else if (vertical === 'bottom') vAlign = 'bottom'
    out.push({
      numFmtId: numAttr(match[0], 'numFmtId') ?? 0,
      fontId: numAttr(match[0], 'fontId') ?? 0,
      fillId: numAttr(match[0], 'fillId') ?? 0,
      borderId: numAttr(match[0], 'borderId') ?? 0,
      hAlign,
      vAlign,
      wrap: attr(alignTag, 'wrapText') === '1' || attr(alignTag, 'wrapText') === 'true',
    })
    void attrs
  }
  return out
}

function buildStyles(xml: string): CellStyle[] {
  if (!xml) return []
  const numFmts = new Map<number, string>()
  const numFmtBlock = tagBlock(xml, 'numFmts')
  for (const match of numFmtBlock.matchAll(/<numFmt\b[^>]*\/>/g)) {
    const id = numAttr(match[0], 'numFmtId')
    const code = attr(match[0], 'formatCode')
    if (id !== null && code) numFmts.set(id, code)
  }

  const fontsBlock = tagBlock(xml, 'fonts')
  const fonts = [...fontsBlock.matchAll(/<font\b[^>]*>([\s\S]*?)<\/font>/g)].map((m) => parseFont(m[1]))
  if (!fonts.length) fonts.push({})

  const fillsBlock = tagBlock(xml, 'fills')
  const fills = [...fillsBlock.matchAll(/<fill\b[^>]*>([\s\S]*?)<\/fill>/g)].map((m) => parseFill(m[1]))

  const bordersBlock = tagBlock(xml, 'borders')
  const borders = [...bordersBlock.matchAll(/<border\b[^>]*>([\s\S]*?)<\/border>/g)].map((m) =>
    parseBorders(m[1]),
  )

  const xfs = parseXfs(xml)
  return xfs.map((xf) => {
    const style: CellStyle = {}
    const font = fonts[xf.fontId]
    if (font) {
      if (font.bold) style.bold = true
      if (font.italic) style.italic = true
      if (font.underline) style.underline = true
      if (font.strike) style.strike = true
      if (font.size && font.size !== 11) style.fontSize = font.size
      if (
        font.color &&
        font.color !== '#000000' &&
        font.color !== '#111111' &&
        font.color !== '#1F2937'
      ) {
        style.color = font.color
      }
      // 忽略 Calibri 等默认字体，跟随应用字体
    }
    const bg = fills[xf.fillId]
    if (bg && bg !== '#FFFFFF') style.bg = bg
    const border = borders[xf.borderId]
    if (border) style.borders = border
    if (xf.hAlign) style.hAlign = xf.hAlign
    if (xf.vAlign) style.vAlign = xf.vAlign
    if (xf.wrap) style.wrap = true
    const code = numFmts.get(xf.numFmtId) ?? BUILTIN_NUMFMT[xf.numFmtId]
    const numFmt = mapExcelNumberFormat(code)
    if (numFmt) style.numFmt = numFmt
    return style
  })
}

function normalizeSheetPath(target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  if (target.startsWith('xl/')) return target
  return 'xl/' + target.replace(/^\.\//, '')
}

/** 只解压样式相关部件，避免整包解压（sharedStrings 往往最大） */
function wantedEntry(name: string): boolean {
  return (
    name === 'xl/styles.xml' ||
    name === 'xl/workbook.xml' ||
    name === 'xl/_rels/workbook.xml.rels' ||
    /(^|\/)worksheets\/[^/]+\.xml$/.test(name)
  )
}

const SPACE = 32
const GT = 62
const SLASH = 47
const EQ = 61
const QUOTE = 34
const REF_CODE = 114
const STYLE_CODE = 115

/**
 * 在单个标签字符串上查找属性值。
 * 只搜索标签本身（先 slice 再查），避免「找不到属性时 indexOf 扫到整张表末尾」。
 */
function attrIn(tag: string, name: string): string | null {
  const needle = name + '="'
  let i = 0
  while (true) {
    const at = tag.indexOf(needle, i)
    if (at < 0) return null
    const prev = at === 0 ? SPACE : tag.charCodeAt(at - 1)
    if (prev <= SPACE) {
      const start = at + needle.length
      const end = tag.indexOf('"', start)
      if (end < 0) return null
      return tag.slice(start, end)
    }
    i = at + 1
  }
}

/**
 * 扫描工作表 XML，记录「单元格数字键 → 样式下标」。
 * 只处理带 s 属性且样式非空白的单元格：单遍定位 `<c` 标签，标签内用字符码
 * 提取 r / s 两个属性，不额外创建标签字符串（60 万格可省掉 60 万次 slice）。
 */
function scanStyleIds(xml: string, styleCount: number, hasStyle: boolean[]): Map<number, number> {
  const out = new Map<number, number>()
  let i = 0
  while (true) {
    const open = xml.indexOf('<c', i)
    if (open < 0) break
    // `<c` 后必须是空格 / '/' / '>'，排除 <cols>、<cfRule> 等
    const kind = xml.charCodeAt(open + 2)
    if (kind !== SPACE && kind !== SLASH && kind !== GT) {
      i = open + 2
      continue
    }
    const end = xml.indexOf('>', open + 3)
    if (end < 0) break
    let refStart = -1
    let refEnd = -1
    let sid = -1
    let p = open + 3
    while (p < end) {
      // 跳到属性名前
      while (p < end && xml.charCodeAt(p) <= SPACE) p += 1
      if (p >= end) break
      const nameStart = p
      while (p < end && xml.charCodeAt(p) !== EQ) p += 1
      if (p >= end) break
      const nameLen = p - nameStart
      let q = p + 1
      while (q < end && xml.charCodeAt(q) <= SPACE) q += 1
      if (xml.charCodeAt(q) !== QUOTE) {
        p = q + 1
        continue
      }
      const valueStart = q + 1
      const valueEnd = xml.indexOf('"', valueStart)
      if (valueEnd < 0 || valueEnd > end) break
      p = valueEnd + 1
      if (nameLen === 1) {
        const code = xml.charCodeAt(nameStart)
        if (code === REF_CODE) {
          refStart = valueStart
          refEnd = valueEnd
        } else if (code === STYLE_CODE) sid = +xml.slice(valueStart, valueEnd)
      }
    }
    if (refStart >= 0 && Number.isInteger(sid) && sid >= 0 && sid < styleCount && hasStyle[sid]) {
      // 直接解析 A1 地址为数字键，避免为每个单元格创建字符串
      let c = 0
      let p = refStart
      for (; p < refEnd; p++) {
        const code = xml.charCodeAt(p)
        if (code < 65 || code > 90) break
        c = c * 26 + (code - 64)
      }
      let r = 0
      for (; p < refEnd; p++) {
        const code = xml.charCodeAt(p)
        if (code < 48 || code > 57) {
          r = 0
          break
        }
        r = r * 10 + (code - 48)
      }
      if (r > 0 && r <= MAX_ROWS && c > 0 && c <= MAX_COLS) {
        out.set(key(r - 1, c - 1), sid)
      }
    }
    i = end + 1
  }
  return out
}

/** 解析 `<cols>`：列宽（字符宽度换算成像素，与旧逻辑一致）与隐藏列 */
function scanCols(xml: string): { colWidths: Array<[number, number]>; hiddenCols: number[] } {
  const colWidths: Array<[number, number]> = []
  const hiddenCols: number[] = []
  const open = xml.indexOf('<cols')
  if (open < 0) return { colWidths, hiddenCols }
  const close = xml.indexOf('</cols>', open)
  const limit = close < 0 ? xml.length : close
  let i = open + 5
  while (i < limit) {
    const at = xml.indexOf('<col ', i)
    if (at < 0 || at >= limit) break
    const end = xml.indexOf('>', at + 5)
    if (end < 0 || end > limit) break
    const tag = xml.slice(at, end + 1)
    const min = attrIn(tag, 'min')
    const max = attrIn(tag, 'max')
    const width = attrIn(tag, 'width')
    if (min !== null) {
      const from = Math.max(0, +min - 1)
      const to = Math.min(max !== null ? +max - 1 : from, 4095)
      if (width !== null) {
        const px = +width * 7.5 + 5
        if (px > 0) {
          for (let c = from; c <= to; c++) colWidths.push([c, px])
        }
      }
      const hidden = attrIn(tag, 'hidden')
      if (hidden === '1' || hidden === 'true') {
        for (let c = from; c <= to; c++) hiddenCols.push(c)
      }
    }
    i = end + 1
  }
  return { colWidths, hiddenCols }
}

/** 解析 `<row ht hidden>`：行高（磅 → 像素）与隐藏行 */
function scanRows(xml: string): { rowHeights: Array<[number, number]>; hiddenRows: number[] } {
  const rowHeights: Array<[number, number]> = []
  const hiddenRows: number[] = []
  let i = 0
  while (true) {
    const at = xml.indexOf('<row ', i)
    if (at < 0) break
    const end = xml.indexOf('>', at + 5)
    if (end < 0) break
    const tag = xml.slice(at, end + 1)
    const ref = attrIn(tag, 'r')
    if (ref !== null) {
      const row = +ref - 1
      const height = attrIn(tag, 'ht')
      if (height !== null) {
        const px = (+height * 96) / 72
        if (px > 0) rowHeights.push([row, px])
      }
      const hidden = attrIn(tag, 'hidden')
      if (hidden === '1' || hidden === 'true') hiddenRows.push(row)
    }
    i = end + 1
  }
  return { rowHeights, hiddenRows }
}

export interface ReadXlsxExtrasOptions {
  /** 只扫描这些工作表（用于两段式导入的第二段） */
  names?: readonly string[]
  /** 跳过列宽 / 行高扫描（调用方改用 SheetJS 的 !cols / !rows） */
  scanSizes?: boolean
}

export function readXlsxExtras(
  bytes: Uint8Array | ArrayBuffer,
  options: ReadXlsxExtrasOptions = {},
): Map<string, SheetExtras> {
  const result = new Map<string, SheetExtras>()
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const wanted = options.names?.length ? new Set(options.names) : null
  let keepPaths: Set<string> | null = null
  if (wanted) {
    const parts = readWorkbookParts(raw)
    if (parts) {
      keepPaths = new Set(
        parts.sheets.filter((sheet) => wanted.has(sheet.name)).map((sheet) => sheet.path),
      )
    }
  }
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(raw, {
      filter: (file) => {
        if (!wantedEntry(file.name)) return false
        if (!wanted || !keepPaths) return true
        // 选中表以外的工作表不再解压（这是第二段最大的省时点）
        return !/(^|\/)worksheets\/[^/]+\.xml$/.test(file.name) || keepPaths.has(file.name)
      },
    })
  } catch {
    return result
  }
  // 少数生成器的表路径不在 xl/worksheets/ 下：找不到时退回整包解压
  let allFiles: Record<string, Uint8Array> | null = null
  const sheetBytesOf = (path: string): Uint8Array | undefined => {
    const hit = files[path]
    if (hit) return hit
    if (!allFiles) {
      try {
        allFiles = unzipSync(raw)
      } catch {
        allFiles = {}
      }
    }
    return allFiles[path]
  }
  const stylesXml = files['xl/styles.xml'] ? strFromU8(files['xl/styles.xml']) : ''
  const styles = buildStyles(stylesXml)
  const hasStyle = styles.map((style) => Object.keys(style).length > 0)
  const workbookXml = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : ''
  const relsXml = files['xl/_rels/workbook.xml.rels']
    ? strFromU8(files['xl/_rels/workbook.xml.rels'])
    : ''

  const relMap = new Map<string, string>()
  for (const match of relsXml.matchAll(/<Relationship\b[^>]*\/>/g)) {
    const id = attr(match[0], 'Id')
    const target = attr(match[0], 'Target')
    if (id && target) relMap.set(id, normalizeSheetPath(target))
  }

  const sheetTags = [...workbookXml.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => m[0])
  sheetTags.forEach((tag, index) => {
    const name = attr(tag, 'name')
    if (!name) return
    if (wanted && !wanted.has(name)) return
    const rid = attr(tag, 'r:id') ?? attr(tag, 'id')
    const path = (rid && relMap.get(rid)) || `xl/worksheets/sheet${index + 1}.xml`
    const sheetBytes = sheetBytesOf(path)
    if (!sheetBytes) return
    const sheetXml = strFromU8(sheetBytes)
    const styleIds = scanStyleIds(sheetXml, styles.length, hasStyle)
    const colSizes =
      options.scanSizes === false ? { colWidths: [], hiddenCols: [] } : scanCols(sheetXml)
    const rowSizes =
      options.scanSizes === false ? { rowHeights: [], hiddenRows: [] } : scanRows(sheetXml)

    let freezeRows = 0
    let freezeCols = 0
    const pane = /<pane\b[^>]*\/?>/.exec(sheetXml)?.[0]
    if (pane) {
      const state = attr(pane, 'state')
      if (!state || state === 'frozen' || state === 'frozenSplit') {
        freezeRows = Math.max(0, numAttr(pane, 'ySplit') ?? 0)
        freezeCols = Math.max(0, numAttr(pane, 'xSplit') ?? 0)
      }
    }
    const extras: SheetExtras = {
      styleIds,
      palette: styles,
      colWidths: colSizes.colWidths,
      rowHeights: rowSizes.rowHeights,
      hiddenCols: colSizes.hiddenCols,
      hiddenRows: rowSizes.hiddenRows,
      freezeRows,
      freezeCols,
    }
    result.set(name, extras)
    // 如果名称在 SheetJS 侧被清洗，仍能按序号兜底（只在未筛选工作表时有效）
    if (!wanted) result.set(`__index__${index}`, extras)
  })
  return result
}
