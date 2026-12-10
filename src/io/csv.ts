import type { Workbook } from '../core/workbook'
import { Workbook as WorkbookClass } from '../core/workbook'
import { mapExcelNumberFormat, parseInput } from '../core/format'
import { parseDelimited } from '../core/clipboard'
import type { EditorModel } from '../core/model'

function csvField(text: string): string {
  if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"'
  return text
}

/**
 * 解码 CSV / 文本文件。
 * Excel 在中文 Windows 上默认导出 ANSI（GBK / GB18030），直接 file.text()
 * 按 UTF-8 解码会变成乱码；这里依次识别 BOM、UTF-16、UTF-8、GB18030。
 */
export function decodeCsvBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(3))
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(bytes.subarray(2))
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(bytes.subarray(2))
  }

  // 无 BOM 的 UTF-16：ASCII 字符会形成大量零字节，按零字节奇偶位置判断字节序
  if (bytes.length >= 4) {
    const sample = bytes.subarray(0, Math.min(512, bytes.length))
    let evenZeros = 0
    let oddZeros = 0
    for (let i = 0; i < sample.length; i++) {
      if (sample[i] !== 0) continue
      if (i % 2 === 0) evenZeros += 1
      else oddZeros += 1
    }
    if (oddZeros > sample.length / 4 && oddZeros > evenZeros * 3) {
      return new TextDecoder('utf-16le', { fatal: false }).decode(bytes)
    }
    if (evenZeros > sample.length / 4 && evenZeros > oddZeros * 3) {
      return new TextDecoder('utf-16be', { fatal: false }).decode(bytes)
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // 不是合法 UTF-8：按中文 Excel 常见的 GB18030 / GBK 解码
  }
  try {
    return new TextDecoder('gb18030', { fatal: false }).decode(bytes)
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  }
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
