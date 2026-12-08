import { serializeWorkbook } from '../core/serialize'
import { parseXlsx } from './xlsx'
import type { XlsxSheetInfo } from './xlsx'

interface WorkerScope {
  onmessage: ((event: MessageEvent<ArrayBuffer>) => void) | null
  postMessage: (message: unknown) => void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (event) => {
  try {
    const parsed = parseXlsx(event.data)
    const activeSheetId = parsed.workbook.sheets[0]?.id ?? ''
    // 直接回传 JSON 字符串，避免结构化克隆上百万个二维数组
    const json = JSON.stringify(serializeWorkbook(parsed.workbook, activeSheetId))
    const sheets: XlsxSheetInfo[] = parsed.sheets
    scope.postMessage({ json, sheets })
  } catch (err) {
    scope.postMessage({ error: err instanceof Error ? err.message : String(err) })
  }
}
