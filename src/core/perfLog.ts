/**
 * 临时性能日志。
 *
 * 默认开启，统一带 `[GridSheet perf]` 前缀；在控制台执行
 * `window.__gridsheetPerf = false` 可关闭。
 * 排查结束后可以删除本文件及其调用。
 */

const PREFIX = '[GridSheet perf]'
const MAX_BUFFER = 10_000
const bootTime = typeof performance !== 'undefined' ? performance.now() : Date.now()
let installed = false

interface PerfBufferEntry {
  at: number
  event: string
  detail?: Record<string, unknown>
}

const buffer: PerfBufferEntry[] = []

interface PerfGlobal {
  __gridsheetPerf?: boolean
  __gridsheet?: {
    model?: {
      sheet?: { name?: string; cells?: { size: number } }
    }
  }
}

function perfGlobal(): PerfGlobal | null {
  return typeof globalThis === 'undefined' ? null : (globalThis as PerfGlobal)
}

export function perfEnabled(): boolean {
  // 只在实际浏览器页面中输出，避免 vitest / Node 测试日志被刷屏
  if (typeof window === 'undefined') return false
  return perfGlobal()?.__gridsheetPerf !== false
}

export function perfNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function round(ms: number): number {
  return Math.round(ms * 10) / 10
}

function currentSheetName(): string | undefined {
  return perfGlobal()?.__gridsheet?.model?.sheet?.name
}

function heapMB(): number | null {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
  return memory ? Math.round((memory.usedJSHeapSize / 1024 / 1024) * 10) / 10 : null
}

export function perfLog(event: string, detail?: Record<string, unknown>): void {
  if (!perfEnabled()) return
  buffer.push({
    at: Math.round((perfNow() - bootTime) * 10) / 10,
    event,
    detail,
  })
  if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER)
  if (detail) console.log(`${PREFIX} ${event}`, detail)
  else console.log(`${PREFIX} ${event}`)
}

/** 当前缓存的日志快照（可复制 / 下载） */
export function perfLogSnapshot(): string {
  return JSON.stringify(
    {
      capturedAt: new Date().toISOString(),
      url: typeof location !== 'undefined' ? location.href : '',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      entries: buffer,
    },
    null,
    2,
  )
}

export function clearPerfLog(): void {
  buffer.length = 0
  perfLog('log cleared')
}

export function savePerfLog(): void {
  if (typeof document === 'undefined') return
  const text = perfLogSnapshot()
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  link.href = url
  link.download = `gridsheet-perf-${stamp}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
  console.log(`${PREFIX} 已下载日志文件（${buffer.length} 条）`)
}

export async function copyPerfLog(): Promise<void> {
  const text = perfLogSnapshot()
  try {
    await navigator.clipboard.writeText(text)
    console.log(`${PREFIX} 日志已复制到剪贴板（${buffer.length} 条）`)
  } catch (err) {
    console.warn(`${PREFIX} 复制失败，请在控制台执行 __gridsheetPerfSnapshot() 获取文本`, err)
  }
}

/** 记录一次耗时；只在超过阈值时输出，避免滚动/重绘刷屏 */
export function perfLogIfSlow(
  event: string,
  start: number,
  thresholdMs = 8,
  detail: Record<string, unknown> = {},
): number {
  const ms = perfNow() - start
  if (ms >= thresholdMs) perfLog(event, { ...detail, ms: round(ms) })
  return ms
}

/** 无条件记录一次耗时 */
export function perfLogDuration(
  event: string,
  start: number,
  detail: Record<string, unknown> = {},
): number {
  const ms = perfNow() - start
  perfLog(event, { ...detail, ms: round(ms) })
  return ms
}

export function installPerfObservers(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  const globals = window as unknown as Record<string, unknown>
  globals.__gridsheetPerfSave = savePerfLog
  globals.__gridsheetPerfCopy = copyPerfLog
  globals.__gridsheetPerfClear = clearPerfLog
  globals.__gridsheetPerfSnapshot = perfLogSnapshot
  perfLog('logging enabled', {
    hint: '复现后执行 __gridsheetPerfSave() 下载日志，或 __gridsheetPerfCopy() 复制；window.__gridsheetPerf = false 可关闭',
    ua: navigator.userAgent,
    heapMB: heapMB(),
  })
  try {
    if (!PerformanceObserver.supportedEntryTypes?.includes('longtask')) return
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const attribution = (entry as PerformanceEntry & {
          attribution?: Array<{
            containerType?: string
            containerName?: string
            containerSrc?: string
          }>
        }).attribution
        const source = attribution
          ?.map((item) => item.containerType || item.containerName || item.containerSrc)
          .filter(Boolean)
          .join(', ')
        perfLog('longtask', {
          ms: round(entry.duration),
          at: round(entry.startTime),
          sheet: currentSheetName(),
          heapMB: heapMB(),
          source,
        })
      }
    })
    observer.observe({ entryTypes: ['longtask'] })
  } catch {
    // 浏览器不支持 longtask 时只保留手动日志
  }
}
