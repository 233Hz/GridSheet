import { get, set, del } from 'idb-keyval'
import { createMainThreadYielder } from '../core/schedule'
import { perfLog, perfLogDuration, perfNow } from '../core/perfLog'
import {
  decodeDocAsync,
  encodeWorkbookAsync,
  workbookFromDoc,
} from '../core/serialize'
import type { EditorModel } from '../core/model'
import type { Workbook } from '../core/workbook'

const KEY = 'gridsheet:document:v1'

export interface LoadedDocument {
  workbook: Workbook
  activeSheetIndex: number
}

export async function loadAutosaved(): Promise<LoadedDocument | null> {
  const start = perfNow()
  try {
    const bytes = await get<Uint8Array>(KEY)
    if (!bytes) return null
    const doc = await decodeDocAsync(bytes)
    const workbook = workbookFromDoc(doc)
    perfLogDuration('autosave: load', start, {
      bytes: bytes.length,
      sheets: workbook.sheets.map((sheet) => ({ name: sheet.name, cells: sheet.cells.size })),
    })
    return { workbook, activeSheetIndex: doc.activeSheetIndex ?? 0 }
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
  private idle: number | null = null
  private disposed = false
  private flushing: Promise<void> | null = null
  private dirtyDuringFlush = false
  private yieldToMain = createMainThreadYielder()

  constructor(
    private model: EditorModel,
    private onState: (state: SaveState) => void,
  ) {}

  private cancelIdle(): void {
    if (this.idle === null) return
    if (typeof cancelIdleCallback === 'function') cancelIdleCallback(this.idle)
    this.idle = null
  }

  schedule(delay = 1200): void {
    if (this.disposed) return
    if (this.flushing) {
      // 正在分块序列化：结束后补一次，避免写入落后于编辑
      this.dirtyDuringFlush = true
      return
    }
    if (this.timer) clearTimeout(this.timer)
    this.cancelIdle()
    this.onState('saving')
    this.timer = setTimeout(() => {
      this.timer = null
      // 等主线程空闲再序列化，避免打断输入 / 滚动
      if (typeof requestIdleCallback === 'function') {
        this.idle = requestIdleCallback(
          () => {
            this.idle = null
            void this.flush()
          },
          { timeout: 1500 },
        )
      } else {
        void this.flush()
      }
    }, delay)
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.cancelIdle()
    if (this.disposed) return
    if (this.flushing) {
      this.dirtyDuringFlush = true
      return this.flushing
    }
    this.flushing = this.write()
    try {
      await this.flushing
    } finally {
      this.flushing = null
    }
    if (this.dirtyDuringFlush && !this.disposed) {
      this.dirtyDuringFlush = false
      this.schedule(0)
    }
  }

  private async write(): Promise<void> {
    const start = perfNow()
    perfLog('autosave: write start', {
      active: this.model.sheet.name,
      sheets: this.model.workbook.sheets.length,
    })
    try {
      // 分块构建 JSON + 流式 gzip：批间让出主线程，避免大文档存档时卡顿
      const bytes = await encodeWorkbookAsync(this.model.workbook, this.model.activeSheetId, {
        yieldToMain: this.yieldToMain,
      })
      const persistStart = perfNow()
      await set(KEY, bytes)
      perfLogDuration('autosave: persisted', persistStart, { bytes: bytes.length })
      if (!this.disposed) this.onState('saved')
    } catch (err) {
      console.warn('[autosave] 保存失败', err)
      if (!this.disposed) this.onState('error')
    }
    perfLogDuration('autosave: write done', start)
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.cancelIdle()
    this.onState('idle')
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.cancelIdle()
  }
}
