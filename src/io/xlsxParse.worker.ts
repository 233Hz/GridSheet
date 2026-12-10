import { parseXlsxColumnar } from './xlsx'
import type { ColumnarWorkbookData } from './xlsxColumnar'
import { columnarTransferables } from './xlsxColumnar'
import { inspectWorkbookZip } from './xlsxZip'
import type { XlsxWorkerRequest, XlsxWorkerResponse } from './xlsxProtocol'

interface WorkerScope {
  onmessage: ((event: MessageEvent<XlsxWorkerRequest>) => void) | null
  postMessage: (message: XlsxWorkerResponse, transfer?: Transferable[]) => void
}

const scope = self as unknown as WorkerScope
let buffer: ArrayBuffer | null = null

function post(message: XlsxWorkerResponse, transfer?: Transferable[]): void {
  scope.postMessage(message, transfer)
}

function sendError(err: unknown): void {
  post({ type: 'error', message: err instanceof Error ? err.message : String(err) })
}

function sendParsed(data: ColumnarWorkbookData): void {
  post({ type: 'parsed', data }, columnarTransferables(data))
}

function progressReporter(): (progress: { sheet: string; ratio: number }) => void {
  let last = 0
  return (progress) => {
    const now = Date.now()
    // 进度更新间隔 ≤ 200ms；完成时允许立即发送
    if (progress.ratio < 1 && now - last < 100) return
    last = now
    post({ type: 'progress', sheet: progress.sheet, ratio: progress.ratio })
  }
}

function sheetInfos(data: ColumnarWorkbookData): Array<{ name: string; rows: number; cols: number }> {
  return data.sheets.map(({ name, rowCount, colCount }) => ({ name, rows: rowCount, cols: colCount }))
}

scope.onmessage = (event) => {
  const message = event.data
  if (message.type === 'inspect') {
    buffer = message.buffer
    try {
      const sheets = inspectWorkbookZip(new Uint8Array(message.buffer))
      if (sheets) {
        post({
          type: 'inspected',
          sheets: sheets.map(({ name, rows, cols }) => ({ name, rows, cols })),
        })
        return
      }
      // .xls 或无法读取 zip 中央目录：直接完整解析（内容通常较小）
      const data = parseXlsxColumnar(message.buffer, undefined, progressReporter())
      post({ type: 'inspected', sheets: sheetInfos(data), data }, columnarTransferables(data))
    } catch (err) {
      sendError(err)
    }
    return
  }

  if (message.type === 'parse') {
    if (!buffer) {
      post({ type: 'error', message: 'xlsx 数据尚未载入' })
      return
    }
    try {
      const data = parseXlsxColumnar(buffer, message.names, progressReporter())
      sendParsed(data)
    } catch (err) {
      sendError(err)
    }
  }
}
