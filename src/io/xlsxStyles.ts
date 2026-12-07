import { strFromU8, unzipSync } from 'fflate'
import type { BorderSide, BorderStyle, Borders, CellStyle } from '../core/types'
import { mapExcelNumberFormat } from '../core/format'

/**
 * 轻量 xlsx 样式读取器。
 *
 * SheetJS 社区版只解析值/公式，不解析字体、填充、边框。
 * 这里直接用 fflate 解包后读取 styles.xml 与各 sheet 的 `s` 属性，
 * 把 Excel 样式映射成我们自己的 CellStyle，实现「导出后再导入」不丢格式。
 */

export interface SheetExtras {
  styles: Map<string, CellStyle>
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
  if (style === 'medium' || style === 'mediumDashed' || style === 'mediumDashDot' || style === 'mediumDashDotDot' || style === 'slantDashDot') {
    return 'medium'
  }
  if (style === 'thick' || style === 'double') return 'thick'
  if (style === 'dashed') return 'dashed'
  if (style === 'dotted' || style === 'hair') return 'dotted'
  return 'thin'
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

export function readXlsxExtras(bytes: Uint8Array | ArrayBuffer): Map<string, SheetExtras> {
  const result = new Map<string, SheetExtras>()
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
  } catch {
    return result
  }
  const stylesXml = files['xl/styles.xml'] ? strFromU8(files['xl/styles.xml']) : ''
  const styles = buildStyles(stylesXml)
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
    const rid = attr(tag, 'r:id') ?? attr(tag, 'id')
    const path = (rid && relMap.get(rid)) || `xl/worksheets/sheet${index + 1}.xml`
    const sheetBytes = files[path]
    if (!sheetBytes) return
    const sheetXml = strFromU8(sheetBytes)
    const styleMap = new Map<string, CellStyle>()
    for (const cell of sheetXml.matchAll(/<c\b[^>]*>/g)) {
      const ref = attr(cell[0], 'r')
      const sid = numAttr(cell[0], 's')
      if (!ref || sid === null) continue
      const style = styles[sid]
      if (!style) continue
      styleMap.set(ref, style)
    }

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
    const extras: SheetExtras = { styles: styleMap, freezeRows, freezeCols }
    result.set(name, extras)
    // 如果名称在 SheetJS 侧被清洗，仍能按序号兜底
    result.set(`__index__${index}`, extras)
  })
  return result
}
