import type { Workbook } from '../core/workbook'
import { Workbook as WorkbookClass } from '../core/workbook'
import { mapExcelNumberFormat, parseInput } from '../core/format'
import { parseDelimited } from '../core/clipboard'
import type { EditorModel } from '../core/model'

function csvField(text: string): string {
  if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"'
  return text
}

/** 导出当前工作表为 CSV（使用显示值） */
export function exportCSV(model: EditorModel): string {
  const sheet = model.sheet
  const bounds = sheet.usedBounds()
  if (bounds.rows === 0 || bounds.cols === 0) return ''
  const lines: string[] = []
  for (let r = 0; r < bounds.rows; r++) {
    const fields: string[] = []
    for (let c = 0; c < bounds.cols; c++) {
      fields.push(csvField(model.displayText(sheet, r, c)))
    }
    lines.push(fields.join(','))
  }
  return lines.join('\r\n')
}

/** 导入 CSV 文本（自动识别数字、日期、公式） */
export function importCSV(text: string, sheetName = 'CSV 导入'): Workbook {
  const rows = parseDelimited(text, ',')
  const workbook = new WorkbookClass(false)
  const sheet = workbook.addSheet(sheetName)
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]
    for (let c = 0; c < row.length; c++) {
      const raw = row[c]
      if (raw === '') continue
      const parsed = parseInput(raw)
      if (!parsed.cell) continue
      const cell = { ...parsed.cell }
      if (parsed.style) cell.s = workbook.styles.intern(parsed.style)
      sheet.loadCell(r, c, cell)
    }
  }
  return workbook
}

export { mapExcelNumberFormat }
