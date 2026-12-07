import type { Cell, CellStyle, Range } from './types'
import { colLabel } from './types'
import type { EditorModel } from './model'
import type { Sheet } from './sheet'

export function escapeTSVField(value: string): string {
  if (/[\t\n\r"]/.test(value)) {
    return '"' + value.replace(/"/g, '""') + '"'
  }
  return value
}

/** 选区 → TSV（使用显示值，方便与 Excel/Sheets 互通） */
export function rangeToTSV(model: EditorModel, sheet: Sheet, range: Range): string {
  const lines: string[] = []
  for (let r = range.r1; r <= range.r2; r++) {
    const cells: string[] = []
    for (let c = range.c1; c <= range.c2; c++) {
      let text = model.displayText(sheet, r, c)
      // 纯数字不应被当成文本导出
      cells.push(escapeTSVField(text))
    }
    lines.push(cells.join('\t'))
  }
  return lines.join('\r\n')
}

/** 选区 → HTML 表格（带基础样式，粘到 Word/网页里效果接近） */
export function rangeToHTML(model: EditorModel, sheet: Sheet, range: Range): string {
  const rows: string[] = []
  for (let r = range.r1; r <= range.r2; r++) {
    const cells: string[] = []
    for (let c = range.c1; c <= range.c2; c++) {
      const cell = sheet.get(r, c)
      const style = model.workbook.styles.get(cell?.s)
      const text = escapeHTML(model.displayText(sheet, r, c))
      const css = cssForStyle(style)
      cells.push(`<td${css ? ` style="${css}"` : ''}>${text || '&nbsp;'}</td>`)
    }
    rows.push(`<tr>${cells.join('')}</tr>`)
  }
  return `<table border="1" style="border-collapse:collapse">${rows.join('')}</table>`
}

function cssForStyle(style: CellStyle): string {
  const parts: string[] = []
  if (style.bold) parts.push('font-weight:600')
  if (style.italic) parts.push('font-style:italic')
  const deco: string[] = []
  if (style.underline) deco.push('underline')
  if (style.strike) deco.push('line-through')
  if (deco.length) parts.push(`text-decoration:${deco.join(' ')}`)
  if (style.color) parts.push(`color:${style.color}`)
  if (style.bg) parts.push(`background-color:${style.bg}`)
  if (style.hAlign) parts.push(`text-align:${style.hAlign}`)
  if (style.vAlign) parts.push(`vertical-align:${style.vAlign === 'middle' ? 'middle' : style.vAlign === 'bottom' ? 'bottom' : 'top'}`)
  if (style.wrap) parts.push('white-space:pre-wrap')
  if (style.numFmt === 'currency') parts.push('mso-number-format:"\\u00a5#,##0.00"')
  return parts.join(';')
}

export function escapeHTML(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 解析 TSV / CSV 文本（支持引号转义、CRLF） */
export function parseDelimited(text: string, delimiter = '\t'): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let i = 0
  const pushField = () => {
    row.push(field)
    field = ''
  }
  const pushRow = () => {
    pushField()
    rows.push(row)
    row = []
  }
  while (i < text.length) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        quoted = false
        i++
        continue
      }
      field += ch
      i++
      continue
    }
    if (ch === '"' && field === '') {
      quoted = true
      i++
      continue
    }
    if (ch === delimiter) {
      pushField()
      i++
      continue
    }
    if (ch === '\r') {
      if (text[i + 1] === '\n') i++
      pushRow()
      i++
      continue
    }
    if (ch === '\n') {
      pushRow()
      i++
      continue
    }
    field += ch
    i++
  }
  if (field !== '' || row.length) pushRow()
  // 去掉末尾由换行造成的空行
  while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop()
  return rows
}

/** 内部剪贴板：保留原始值与样式，粘贴时优先使用 */
export function captureRange(sheet: Sheet, range: Range): (Cell | null)[][] {
  const matrix: (Cell | null)[][] = []
  for (let r = range.r1; r <= range.r2; r++) {
    const row: (Cell | null)[] = []
    for (let c = range.c1; c <= range.c2; c++) {
      const cell = sheet.get(r, c)
      row.push(cell ? { v: cell.v, f: cell.f, s: cell.s } : null)
    }
    matrix.push(row)
  }
  return matrix
}

export function rangeToA1(range: Range): string {
  const start = colLabel(range.c1) + (range.r1 + 1)
  if (range.r1 === range.r2 && range.c1 === range.c2) return start
  return `${start}:${colLabel(range.c2)}${range.r2 + 1}`
}
