import { get, set, del } from 'idb-keyval'
import { decodeDoc, encodeDoc, serializeWorkbook, workbookFromDoc } from '../core/serialize'
import type { EditorModel } from '../core/model'
import type { Workbook } from '../core/workbook'

const KEY = 'gridsheet:document:v1'

export interface LoadedDocument {
  workbook: Workbook
  activeSheetIndex: number
}

export async function loadAutosaved(): Promise<LoadedDocument | null> {
  try {
    const bytes = await get<Uint8Array>(KEY)
    if (!bytes) return null
    const doc = decodeDoc(bytes)
    return { workbook: workbookFromDoc(doc), activeSheetIndex: doc.activeSheetIndex ?? 0 }
  } catch (err) {
    console.warn('[autosave] 读取失败，忽略本地存档', err)
    return null
  }
}

export async function clearAutosaved(): Promise<void> {
  try {
    await del(KEY)
  } catch {
    // ignore
  }
}

export type SaveState = 'idle' | 'saving' | 'saved' | 'error'

/** 防抖自动保存到 IndexedDB（gzip 压缩） */
export class AutoSaver {
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    private model: EditorModel,
    private onState: (state: SaveState) => void,
  ) {}

  schedule(delay = 1200): void {
    if (this.disposed) return
    if (this.timer) clearTimeout(this.timer)
    this.onState('saving')
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, delay)
  }

  async flush(): Promise<void> {
    if (this.disposed) return
    try {
      const doc = serializeWorkbook(this.model.workbook, this.model.activeSheetId)
      const bytes = encodeDoc(doc)
      await set(KEY, bytes)
      if (!this.disposed) this.onState('saved')
    } catch (err) {
      console.warn('[autosave] 保存失败', err)
      if (!this.disposed) this.onState('error')
    }
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.onState('idle')
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
