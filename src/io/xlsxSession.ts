import type { XlsxSheetInfo } from './xlsx'
import type { ColumnarWorkbookData } from './xlsxColumnar'
import type { XlsxWorkerRequest, XlsxWorkerResponse } from './xlsxProtocol'

export interface XlsxImportProgress {
  sheet: string
  ratio: number
}

export class ImportCancelledError extends Error {
  constructor() {
    super('导入已取消')
    this.name = 'ImportCancelledError'
  }
}

const TIMEOUT = 180_000

function createWorker(): Worker {
  return new Worker(new URL('./xlsxParse.worker.ts', import.meta.url), { type: 'module' })
}

function workerError(event: ErrorEvent): Error {
  return new Error(event.message || 'xlsx Worker 异常')
}

/**
 * 一次 xlsx 导入会话。
 *
 * 第一段只让 Worker 读取工作表名与规模，用于弹窗；确认后才把选中表名发回去
 * 做第二段解析。取消 / 关闭对话框时直接 terminate，未勾选的工作表不会被解析。
 */
export class XlsxImportSession {
  readonly sheets: XlsxSheetInfo[]
  private worker: Worker | null = null
  private data: ColumnarWorkbookData | null = null
  private rejectPending: ((err: Error) => void) | null = null
  private disposed = false

  constructor(sheets: XlsxSheetInfo[], worker: Worker | null, data: ColumnarWorkbookData | null) {
    this.sheets = sheets
    this.worker = worker
    this.data = data
  }

  static async open(
    buffer: ArrayBuffer,
    signal?: AbortSignal,
    onProgress?: (progress: XlsxImportProgress) => void,
  ): Promise<XlsxImportSession> {
    if (typeof Worker === 'undefined') return openOnMainThread(buffer)
    let worker: Worker | null = null
    try {
      worker = createWorker()
      const inspected = await requestInspect(worker, buffer, signal, onProgress)
      const session = new XlsxImportSession(inspected.sheets, inspected.data ? null : worker, inspected.data ?? null)
      if (inspected.data) worker.terminate()
      return session
    } catch (err) {
      worker?.terminate()
      if (err instanceof ImportCancelledError) throw err
      console.warn('[xlsx] Worker 读取失败，回退到主线程', err)
      return openOnMainThread(buffer)
    }
  }

  /** 第二段：只解析选中的工作表（顺序按原工作簿） */
  async parse(
    names: string[],
    onProgress?: (progress: XlsxImportProgress) => void,
  ): Promise<ColumnarWorkbookData> {
    if (this.disposed) throw new ImportCancelledError()
    if (this.data) return this.data
    if (!this.worker) throw new Error('xlsx 解析会话已关闭')
    const worker = this.worker
    return new Promise<ColumnarWorkbookData>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup()
        worker.terminate()
        this.worker = null
        reject(new Error('xlsx 解析超时'))
      }, TIMEOUT)
      const cleanup = () => {
        clearTimeout(timer)
        worker.onmessage = null
        worker.onerror = null
        this.rejectPending = null
      }
      this.rejectPending = (err) => {
        cleanup()
        reject(err)
      }
      worker.onmessage = (event) => {
        const message = event.data as XlsxWorkerResponse
        if (message.type === 'progress') {
          onProgress?.({ sheet: message.sheet, ratio: message.ratio })
          return
        }
        if (message.type === 'parsed') {
          cleanup()
          this.worker = null
          worker.terminate()
          resolve(message.data)
          return
        }
        if (message.type === 'error') {
          cleanup()
          this.worker = null
          worker.terminate()
          reject(new Error(message.message))
        }
      }
      worker.onerror = (event) => {
        cleanup()
        this.worker = null
        worker.terminate()
        reject(workerError(event))
      }
      const request: XlsxWorkerRequest = { type: 'parse', names }
      worker.postMessage(request)
    })
  }

  /** 取消 / 关闭对话框 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.worker?.terminate()
    this.worker = null
    this.data = null
    this.rejectPending?.(new ImportCancelledError())
  }
}

function requestInspect(
  worker: Worker,
  buffer: ArrayBuffer,
  signal?: AbortSignal,
  onProgress?: (progress: XlsxImportProgress) => void,
): Promise<{ sheets: XlsxSheetInfo[]; data?: ColumnarWorkbookData }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      worker.terminate()
      reject(new ImportCancelledError())
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      worker.terminate()
      reject(new Error('xlsx 解析超时'))
    }, TIMEOUT)
    const onAbort = () => {
      cleanup()
      worker.terminate()
      reject(new ImportCancelledError())
    }
    const cleanup = () => {
      clearTimeout(timer)
      worker.onmessage = null
      worker.onerror = null
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    worker.onmessage = (event) => {
      const message = event.data as XlsxWorkerResponse
      if (message.type === 'inspected') {
        cleanup()
        resolve({ sheets: message.sheets, data: message.data })
        return
      }
      if (message.type === 'progress') {
        onProgress?.({ sheet: message.sheet, ratio: message.ratio })
        return
      }
      if (message.type === 'error') {
        cleanup()
        worker.terminate()
        reject(new Error(message.message))
      }
    }
    worker.onerror = (event) => {
      cleanup()
      worker.terminate()
      reject(workerError(event))
    }
    const request: XlsxWorkerRequest = { type: 'inspect', buffer }
    worker.postMessage(request)
  })
}

async function openOnMainThread(buffer: ArrayBuffer): Promise<XlsxImportSession> {
  const { parseXlsxColumnar } = await import('./xlsx')
  const data = parseXlsxColumnar(buffer)
  return new XlsxImportSession(
    data.sheets.map(({ name, rowCount, colCount }) => ({ name, rows: rowCount, cols: colCount })),
    null,
    data,
  )
}
