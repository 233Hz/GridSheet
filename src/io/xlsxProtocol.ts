import type { ColumnarWorkbookData } from './xlsxColumnar'
import type { XlsxSheetInfo } from './xlsx'

export type XlsxWorkerRequest =
  | { type: 'inspect'; buffer: ArrayBuffer }
  | { type: 'parse'; names: string[] }

export type XlsxWorkerResponse =
  | { type: 'inspected'; sheets: XlsxSheetInfo[]; data?: ColumnarWorkbookData }
  | { type: 'progress'; sheet: string; ratio: number }
  | { type: 'parsed'; data: ColumnarWorkbookData }
  | { type: 'error'; message: string }
