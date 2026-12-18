import { create } from 'zustand'
import { EditorModel } from '../core/model'
import type { CellDraft } from '../core/model'
import type { Cell, CellStyle, NumberFormatId, Range, Selection, LinkSide } from '../core/types'
import {
  MAX_COLS,
  MAX_ROWS,
  cellLabel,
  clamp,
  colLabel,
  normRange,
  parseCellLabel,
  singleCellRange,
} from '../core/types'
import { Workbook } from '../core/workbook'
import { createSampleWorkbook } from '../core/sample'
import { createBenchmarkWorkbook } from '../core/benchmark'
import { computeFill } from '../core/fill'
import { translateFormula } from '../core/fill'
import {
  captureRange,
  parseDelimited,
  rangeToHTML,
  rangeToTSV,
} from '../core/clipboard'
import { mergeStyle } from '../core/style'
import { buildRingLayout, ringColor, squareSizeForCount } from '../core/ringLayout'
import { analyzeDuplicates } from '../core/duplicates'
import type { DupAnalysis, DupInputCell, DupMode, DupScope } from '../core/duplicates'
import { createMainThreadYielder } from '../core/schedule'
import { perfLog, perfLogDuration, perfLogIfSlow, perfNow } from '../core/perfLog'
import { parseInput } from '../core/format'
import { GridRenderer } from '../render/renderer'
import { readGridTheme } from '../render/theme'
import { AutoSaver } from '../persistence/autosave'
import type { LoadedDocument, SaveState } from '../persistence/autosave'
import { decodeCsvBytes, exportCSV as buildCSV, importCSV } from '../io/csv'
import { downloadFile } from '../io/download'
import { XlsxImportSession, ImportCancelledError } from '../io/xlsxSession'
import type { XlsxImportProgress } from '../io/xlsxSession'
import type { ColumnarWorkbookData } from '../io/xlsxColumnar'
import { workbookFromColumnarAsync } from '../io/xlsxColumnar'
import { appendSheets } from '../core/merge'

export type ThemeName = 'light' | 'dark'

export interface EditSession {
  r: number
  c: number
  value: string
  initial: string
  source: 'cell' | 'formula-bar'
}

export interface FindState {
  open: boolean
  query: string
  replace: string
  caseSensitive: boolean
  wholeCell: boolean
  matches: Array<{ sheetId: string; r: number; c: number }>
  index: number
  showAll: boolean
  /** 大表查找正在后台分片进行 */
  searching: boolean
}

export interface FilterMenuValue {
  value: string
  count: number
}

export interface FilterMenuState {
  col: number
  x: number
  y: number
  values: FilterMenuValue[]
  selected: string[]
  search: string
  truncated: boolean
}

export interface CompareDiff {
  r: number
  c: number
  aRef: string
  bRef: string
  aValue: string
  bValue: string
}

export interface CompareState {
  open: boolean
  aSheetId: string
  bSheetId: string
  a: Range
  b: Range
  diffs: CompareDiff[]
  diffCount: number
  equal: boolean
}

export interface CompareDraft {
  sheetId: string
  range: Range
}

/** 环形方阵：已记录源区域，等待框选 N×N 目标区域 */
export interface RingLayoutDraft {
  sheetId: string
  range: Range
  size: number
}

/** 唯一值 / 重复值校验的会话状态 */
export interface DupCheckState {
  open: boolean
  sheetId: string
  range: Range
  mode: DupMode
  scope: DupScope
  caseSensitive: boolean
  trim: boolean
  /** 首行为标题时不参与校验 */
  skipFirstRow: boolean
  checking: boolean
  analysis: DupAnalysis | null
  /** 完成校验时的文档版本，用于提示结果已过期 */
  docVersion: number
}

export interface ImportItem {
  key: string
  name: string
  rows: number
  cols: number
}

export interface ImportDialogState {
  title: string
  kind: 'xlsx' | 'csv'
  items: ImportItem[]
  selected: string[]
  append: boolean
}

interface CsvImportEntry extends ImportItem {
  workbook: Workbook
  sheetId: string
}

/** 由 Web Worker 解析完成后回传的列式数据（TypedArray 已转移，不走 JSON） */

type PendingImport =
  | { kind: 'xlsx'; session: XlsxImportSession }
  | { kind: 'csv'; entries: CsvImportEntry[] }

export interface EditorState {
  rev: number
  ready: boolean
  activeSheetId: string
  selection: Selection
  zoom: number
  theme: ThemeName
  edit: EditSession | null
  saveState: SaveState
  loading: string | null
  /** 0..1，null 表示不确定进度 */
  loadingProgress: number | null
  loadingCancelable: boolean
  toast: { id: number; text: string } | null
  find: FindState
  contextMenu: { x: number; y: number } | null
  formatPainter: CellStyle | null
  filterMenu: FilterMenuState | null
  compare: CompareState | null
  compareDraft: CompareDraft | null
  ringLayoutDraft: RingLayoutDraft | null
  dup: DupCheckState | null
  importDialog: ImportDialogState | null
  linkDraft: LinkSide | null
  linkHistory: Array<{ sheetId: string; selection: Selection }>
  editPointing: boolean

  // 选区 / 导航
  selectCell: (r: number, c: number, opts?: { extend?: boolean; add?: boolean }) => void
  selectFullRange: (range: Range, opts?: { add?: boolean }) => void
  selectCols: (c1: number, c2: number) => void
  selectRows: (r1: number, r2: number) => void
  selectAll: () => void
  jumpTo: (label: string) => void
  moveActive: (dr: number, dc: number, extend?: boolean) => void
  setZoom: (zoom: number) => void
  /** 以画布内坐标 (x, y) 为锚点缩放（触屏双指捏合） */
  zoomAt: (zoom: number, x: number, y: number) => void
  toggleTheme: () => void

  // 编辑
  startEdit: (r: number, c: number, seed?: string, source?: 'cell' | 'formula-bar') => void
  updateEdit: (value: string) => void
  commitEdit: (move?: 'down' | 'up' | 'left' | 'right' | 'none') => void
  cancelEdit: () => void
  setEditPointing: (pointing: boolean) => void
  insertReference: (ref: string) => number | null

  // 剪贴板
  copySelection: (cut?: boolean) => void
  pasteFromText: (text: string) => void
  clearSelection: (all?: boolean) => void
  fillDown: () => void
  fillRight: () => void
  autoFill: (target: Range) => void

  // 格式
  toggleInline: (prop: 'bold' | 'italic' | 'underline' | 'strike') => void
  setStylePatch: (patch: Partial<CellStyle>, label?: string) => void
  setNumberFormat: (fmt: NumberFormatId) => void
  applyBorder: (mode: 'all' | 'outer' | 'none' | 'top' | 'bottom' | 'left' | 'right') => void
  clearFormatting: () => void
  toggleFormatPainter: () => void
  applyFormatPainterAt: (r: number, c: number) => boolean
  applyFormatPainterRange: (range: Range) => void
  setTextColor: (color: string | undefined) => void
  setFillColor: (color: string | undefined) => void
  mergeCells: () => void
  unmergeCells: () => void
  setColWidth: (col: number, width: number) => void
  setColWidths: (cols: number[], width: number) => void
  setRowHeight: (row: number, height: number) => void
  setRowHeights: (rows: number[], height: number) => void
  autoFitColumn: (col: number) => void
  autoFitRow: (row: number) => void
  freezeAtActive: () => void
  freezeFirstRow: () => void
  unfreeze: () => void

  // 结构 / 数据
  insertRows: (where: 'above' | 'below') => void
  insertCols: (where: 'left' | 'right') => void
  deleteRows: () => void
  deleteCols: () => void
  hideRows: () => void
  hideCols: () => void
  unhideRows: () => void
  unhideCols: () => void
  sortSelection: (asc: boolean) => void
  undo: () => void
  redo: () => void

  // 筛选
  toggleFilter: () => void
  openFilterMenu: (col: number, x: number, y: number) => void
  updateFilterMenu: (patch: Partial<Pick<FilterMenuState, 'selected' | 'search'>>) => void
  setFilterAll: () => void
  applyFilterMenu: () => void
  clearColumnFilter: () => void
  closeFilterMenu: () => void

  // 区域对比
  compareSelections: () => void
  confirmCompare: () => void
  cancelCompare: () => void
  closeCompare: () => void

  // 环形方阵
  toggleRingLayout: () => void
  finishRingLayout: (range: Range) => void
  cancelRingLayout: () => void

  // 唯一值 / 重复值校验
  openDupCheck: (mode?: DupMode) => void
  closeDupCheck: () => void
  updateDupOptions: (
    patch: Partial<Pick<DupCheckState, 'mode' | 'scope' | 'caseSensitive' | 'trim' | 'skipFirstRow'>>,
  ) => void
  rescanDup: () => void
  gotoDupCell: (r: number, c: number) => void
  selectDupCells: () => void

  // 关联字段
  beginLink: () => void
  confirmLink: () => void
  cancelLink: () => void
  removeLink: (id: string) => void
  navigateLink: (r: number, c: number) => boolean
  navigateLinkBack: () => boolean

  // 工作表
  addSheet: () => void
  removeSheet: (id: string) => void
  renameSheet: (id: string, name: string) => void
  reorderSheet: (from: number, to: number) => void
  setSheetColor: (id: string, color: string | undefined) => void
  selectSheet: (id: string) => void

  // 文件
  newBlank: () => void
  loadSample: () => void
  generateBenchmark: () => void
  openXlsxBuffer: (buffer: ArrayBuffer, fileName: string) => void
  openCsvFiles: (files: File[]) => void
  toggleImportItem: (key: string) => void
  setAllImportItems: (selected: boolean) => void
  setImportAppend: (append: boolean) => void
  confirmImport: () => void
  closeImportDialog: () => void
  cancelLoading: () => void
  exportXlsxFile: () => void
  exportCsvFile: () => void
  saveNow: () => void

  // 查找
  openFind: () => void
  closeFind: () => void
  updateFind: (patch: Partial<FindState>) => void
  findNext: (dir?: 1 | -1) => void
  toggleFindAll: () => void
  gotoFindMatch: (index: number) => void
  replaceCurrent: () => void
  replaceAll: () => void

  // 菜单 / 提示
  openContextMenu: (x: number, y: number) => void
  closeContextMenu: () => void
  notify: (text: string) => void
}

let modelRef: EditorModel | null = null
let rendererRef: GridRenderer | null = null
let autosaver: AutoSaver | null = null
/** 后台分块任务（公式同步等）使用的让出主线程调度器 */
const yieldToMain = createMainThreadYielder()
let toastSeq = 0
let clipboardFallback = false
let autosaveSuspended = false
/** 已解析但尚未确认导入的文件（选择工作表期间暂存） */
let pendingImport: PendingImport | null = null
/** 当前 xlsx 导入会话（用于取消 / 关闭时终止 Worker） */
let activeXlsxSession: XlsxImportSession | null = null
/** 解析第一段（读取工作表列表）的取消信号 */
let xlsxAbort: AbortController | null = null
/** 用于忽略过期的 xlsx 异步解析结果 */
let xlsxImportToken = 0
/** 当前编辑框内的选区，供点击单元格插入引用时使用 */
let editSelection: { start: number; end: number } | null = null
const editCaretListeners = new Set<(caret: number) => void>()

/** 同步编辑框选区（输入、点击、选中变化时调用） */
export function syncEditSelection(start: number, end = start): void {
  editSelection = { start, end }
}

/** 插入单元格引用后，通知编辑框恢复焦点并设置光标 */
export function onEditCaret(listener: (caret: number) => void): () => void {
  editCaretListeners.add(listener)
  return () => editCaretListeners.delete(listener)
}

function emitEditCaret(caret: number): void {
  for (const listener of editCaretListeners) listener(caret)
}

/** 内部 execCommand('copy') 执行期间，避免 copy 事件处理器递归调用 */
export function isClipboardFallbackActive(): boolean {
  return clipboardFallback
}

export function getModel(): EditorModel {
  if (!modelRef) throw new Error('编辑器尚未初始化')
  return modelRef
}

export function setRenderer(renderer: GridRenderer | null): void {
  rendererRef = renderer
}

export function getRenderer(): GridRenderer | null {
  return rendererRef
}

function initialTheme(): ThemeName {
  try {
    const saved = localStorage.getItem('gridsheet:theme')
    if (saved === 'light' || saved === 'dark') return saved
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark'
  } catch {
    // ignore
  }
  return 'light'
}

function applyThemeToDom(theme: ThemeName): void {
  document.documentElement.dataset.theme = theme
  try {
    localStorage.setItem('gridsheet:theme', theme)
  } catch {
    // ignore
  }
}

function notify(text: string): void {
  const id = ++toastSeq
  useEditorStore.setState({ toast: { id, text } })
  setTimeout(() => {
    if (useEditorStore.getState().toast?.id === id) {
      useEditorStore.setState({ toast: null })
    }
  }, 2600)
}

function selectionSnapshot(model: EditorModel): Selection {
  return {
    ranges: model.selection.ranges.map((r) => ({ ...r })),
    active: { ...model.selection.active },
    anchor: { ...model.selection.anchor },
  }
}

function sameLinkSide(a: LinkSide, b: LinkSide): boolean {
  return a.sheetId === b.sheetId && a.col === b.col && a.r1 === b.r1 && a.r2 === b.r2
}

function copyCellForFill(cell: Cell | null, dr: number, dc: number): Cell | null {
  if (!cell) return null
  if (cell.f !== undefined) {
    return { f: translateFormula(cell.f, dr, dc), s: cell.s }
  }
  return { v: cell.v, s: cell.s }
}

function normalizeClipboardText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd()
}

async function writeSystemClipboard(plain: string, html: string): Promise<void> {
  try {
    if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([plain], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ])
      return
    }
  } catch {
    // 退回到 execCommand
  }
  try {
    clipboardFallback = true
    const handler = (event: ClipboardEvent) => {
      event.clipboardData?.setData('text/plain', plain)
      event.clipboardData?.setData('text/html', html)
      event.preventDefault()
    }
    document.addEventListener('copy', handler as EventListener, { once: true })
    document.execCommand('copy')
    document.removeEventListener('copy', handler as EventListener)
  } catch {
    // ignore
  } finally {
    clipboardFallback = false
  }
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function fileStamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

function formatProgress(label: string, ratio: number | null): string {
  if (ratio === null) return label
  return `${label} ${Math.max(0, Math.min(100, Math.round(ratio * 100)))}%`
}

function disposeXlsxSession(session: XlsxImportSession | null): void {
  session?.dispose()
  if (session && activeXlsxSession === session) activeXlsxSession = null
}

export const useEditorStore = create<EditorState>()((set, get) => {
  const gotoMatch = (index: number) => {
    const find = get().find
    if (!find.matches.length) return
    const i = ((index % find.matches.length) + find.matches.length) % find.matches.length
    const match = find.matches[i]
    const model = getModel()
    if (match.sheetId !== model.activeSheetId) model.setActiveSheet(match.sheetId)
    model.selectRange(singleCellRange(match.r, match.c))
    rendererRef?.ensureVisible(match.r, match.c)
    set({ find: { ...get().find, index: i } })
  }

  // ------------------------------------------------------------------ 异步查找
  // 大表逐格扫描期间会频繁让出主线程，避免输入框卡死。

  let findScanToken = 0
  let findDebounceTimer: ReturnType<typeof setTimeout> | null = null

  const cancelFindScan = () => {
    findScanToken += 1
    if (findDebounceTimer) {
      clearTimeout(findDebounceTimer)
      findDebounceTimer = null
    }
  }

  const startFindScan = (
    find: FindState,
    delay = 160,
    preferredIndex: number | null = null,
  ) => {
    cancelFindScan()
    const token = findScanToken
    const current = get().find
    if (!find.query) {
      set({
        find: {
          ...current,
          query: find.query,
          replace: find.replace,
          caseSensitive: find.caseSensitive,
          wholeCell: find.wholeCell,
          matches: [],
          index: 0,
          searching: false,
        },
      })
      return
    }

    set({
      find: {
        ...current,
        query: find.query,
        replace: find.replace,
        caseSensitive: find.caseSensitive,
        wholeCell: find.wholeCell,
        matches: [],
        index: 0,
        searching: true,
      },
    })

    const model = getModel()
    const sheet = model.sheet
    const scanStart = perfNow()
    perfLog('find: start', {
      sheet: sheet.name,
      query: find.query,
      cells: sheet.cells.size,
      delay,
    })
    const needle = find.caseSensitive ? find.query : find.query.toLowerCase()
    const iterator = sheet.cells.entries()
    const matches: Array<{ sheetId: string; r: number; c: number }> = []
    const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null
    const yieldToMain = (fn: () => void) => {
      if (channel) {
        channel.port1.onmessage = () => fn()
        channel.port2.postMessage(0)
      } else {
        setTimeout(fn, 0)
      }
    }
    // 每片约处理 1.2 万个单元格，既能尽快出结果，也能让输入事件插进来
    const CHUNK = 12_000

    const finish = () => {
      if (token !== findScanToken) return
      const latest = get().find
      if (
        latest.query !== find.query ||
        latest.caseSensitive !== find.caseSensitive ||
        latest.wholeCell !== find.wholeCell
      ) {
        return
      }
      set({ find: { ...latest, matches, index: 0, searching: false } })
      perfLogDuration('find: done', scanStart, {
        sheet: sheet.name,
        query: find.query,
        matches: matches.length,
        cells: sheet.cells.size,
      })
      if (matches.length) {
        const index =
          preferredIndex === null
            ? 0
            : Math.min(Math.max(0, preferredIndex), matches.length - 1)
        gotoMatch(index)
      }
    }

    const step = () => {
      if (token !== findScanToken) return
      for (let i = 0; i < CHUNK; i++) {
        const next = iterator.next()
        if (next.done) {
          finish()
          return
        }
        const [k, cell] = next.value
        const r = Math.floor(k / MAX_COLS)
        const c = k % MAX_COLS
        const text = model.displayTextOf(sheet, r, c, cell)
        if (!text) continue
        const hay = find.caseSensitive ? text : text.toLowerCase()
        const hit = find.wholeCell ? hay === needle : hay.includes(needle)
        if (hit) matches.push({ sheetId: sheet.id, r, c })
      }
      yieldToMain(step)
    }

    if (delay > 0) {
      findDebounceTimer = setTimeout(() => {
        findDebounceTimer = null
        yieldToMain(step)
      }, delay)
    } else {
      yieldToMain(step)
    }
  }

  const commitPending = () => {
    if (get().edit) get().commitEdit('none')
  }

  /** 计算两块区域（可跨工作表）的差异并打开对比结果 */
  const runCompare = (aSheetId: string, a: Range, bSheetId: string, b: Range) => {
    const model = getModel()
    const sheetA = model.getSheet(aSheetId)
    const sheetB = model.getSheet(bSheetId)
    if (!sheetA || !sheetB) {
      notify('对比区域所在的工作表已不存在')
      set({ compareDraft: null })
      return
    }
    const rows = a.r2 - a.r1 + 1
    const cols = a.c2 - a.c1 + 1
    const bRows = b.r2 - b.r1 + 1
    const bCols = b.c2 - b.c1 + 1
    if (rows !== bRows || cols !== bCols) {
      notify(`两块区域大小不一致：${rows}×${cols} 与 ${bRows}×${bCols}`)
      return
    }
    const diffs: CompareDiff[] = []
    let diffCount = 0
    const valueKey = (value: { value: unknown; error: string | null }) =>
      value.error
        ? 'E:' + value.error
        : value.value === null || value.value === undefined
          ? 'N:'
          : typeof value.value + ':' + String(value.value)
    for (let dr = 0; dr < rows; dr++) {
      for (let dc = 0; dc < cols; dc++) {
        const ar = a.r1 + dr
        const ac = a.c1 + dc
        const br = b.r1 + dr
        const bc = b.c1 + dc
        const ca = model.computedCell(sheetA, ar, ac)
        const cb = model.computedCell(sheetB, br, bc)
        if (valueKey(ca) === valueKey(cb)) continue
        diffCount++
        if (diffs.length < 1000) {
          diffs.push({
            r: dr,
            c: dc,
            aRef: cellLabel(ar, ac),
            bRef: cellLabel(br, bc),
            aValue: model.displayText(sheetA, ar, ac),
            bValue: model.displayText(sheetB, br, bc),
          })
        }
      }
    }
    set({
      compare: { open: true, aSheetId, bSheetId, a, b, diffs, diffCount, equal: diffCount === 0 },
      compareDraft: null,
      filterMenu: null,
      contextMenu: null,
      find: { ...get().find, open: false },
    })
  }

  // ------------------------------------------------------------------ 唯一值 / 重复值校验

  let dupScanToken = 0
  let dupScanTimer: ReturnType<typeof setTimeout> | null = null

  const cancelDupScan = () => {
    dupScanToken += 1
    if (dupScanTimer) {
      clearTimeout(dupScanTimer)
      dupScanTimer = null
    }
  }

  /**
   * 从单元格向四周扩展，尽量框住所在的连续数据块。
   * 带预算上限，避免在 20 万行大表上做无限制探测。
   */
  const detectDataRegion = (r: number, c: number): Range | null => {
    const sheet = getModel().sheet
    if (!sheet.get(r, c)) return null
    const bounds = sheet.usedBounds()
    const maxRow = Math.min(bounds.maxRow, r + 200_000)
    const maxCol = Math.min(bounds.maxCol, c + 512)
    let r1 = r
    let r2 = r
    let c1 = c
    let c2 = c
    let budget = 3_000_000
    const rowHasData = (row: number) => {
      for (let cc = c1; cc <= c2 && budget > 0; cc++) {
        budget--
        if (sheet.get(row, cc)) return true
      }
      return false
    }
    const colHasData = (col: number) => {
      // 只探测数据块的头部若干行，够了就能判断这一列是否属于同一块
      const probeEnd = Math.min(r2, r1 + 400)
      for (let rr = r1; rr <= probeEnd && budget > 0; rr++) {
        budget--
        if (sheet.get(rr, col)) return true
      }
      return false
    }
    for (let guard = 0; guard < 128 && budget > 0; guard++) {
      let grew = false
      while (r1 > 0 && budget > 0 && rowHasData(r1 - 1)) {
        r1--
        grew = true
      }
      while (r2 < maxRow && budget > 0 && rowHasData(r2 + 1)) {
        r2++
        grew = true
      }
      while (c1 > 0 && budget > 0 && colHasData(c1 - 1)) {
        c1--
        grew = true
      }
      while (c2 < maxCol && budget > 0 && colHasData(c2 + 1)) {
        c2++
        grew = true
      }
      if (!grew) break
    }
    return { r1, c1, r2, c2 }
  }

  /** 分片读取区域内的显示文本，大表校验期间让出主线程 */
  const startDupScan = (state: DupCheckState, delay = 160) => {
    cancelDupScan()
    const token = dupScanToken
    const model = getModel()
    const sheet = model.getSheet(state.sheetId)
    if (!sheet) {
      set({ dup: null })
      return
    }
    set({ dup: { ...state, checking: true } })

    const r1 = state.skipFirstRow ? state.range.r1 + 1 : state.range.r1
    const { c1, r2, c2 } = state.range
    const entries: DupInputCell[] = []
    const iterator = sheet.cells.entries()
    const CHUNK = 12_000

    const finish = () => {
      if (token !== dupScanToken) return
      const current = get().dup
      if (!current || !current.open || current.sheetId !== state.sheetId) return
      // 用最新的选项分组：选项变更会重新发起扫描，这里只是保证读到的是当前值
      const analysis = analyzeDuplicates(entries, {
        mode: current.mode,
        scope: current.scope,
        caseSensitive: current.caseSensitive,
        trim: current.trim,
      })
      set({ dup: { ...current, checking: false, analysis, docVersion: model.docVersion } })
      rendererRef?.requestDraw()
      perfLog('dup: done', {
        sheet: sheet.name,
        range: state.range,
        mode: current.mode,
        compared: analysis.compared,
        groups: analysis.groupCount,
        marked: analysis.markedCount,
      })
    }

    const step = () => {
      if (token !== dupScanToken) return
      for (let i = 0; i < CHUNK; i++) {
        const next = iterator.next()
        if (next.done) {
          finish()
          return
        }
        const [k, cell] = next.value
        const r = Math.floor(k / MAX_COLS)
        if (r < r1 || r > r2) continue
        const c = k % MAX_COLS
        if (c < c1 || c > c2) continue
        const text = model.displayTextOf(sheet, r, c, cell)
        if (!text) continue
        entries.push({ r, c, text })
      }
      void yieldToMain().then(step)
    }

    if (delay > 0) {
      dupScanTimer = setTimeout(() => {
        dupScanTimer = null
        void yieldToMain().then(step)
      }, delay)
    } else {
      void yieldToMain().then(step)
    }
  }

  /**
   * 公式同步策略：小工作簿直接算完（感知不到）；大工作簿等首帧之后分块同步，
   * 计算期间公式格显示 xlsx 里的缓存结果，避免导入瞬间长时间冻结。
   */
  const scheduleFormulaSync = (model: EditorModel) => {
    const count = model.totalFormulaCount()
    if (count === 0) return
    if (count <= 5000) {
      const start = perfNow()
      model.syncAllFormulas()
      perfLogIfSlow('formula.foreground sync', start, 20, { count, active: model.sheet.name })
      return
    }
    perfLog('formula.background: scheduled', {
      count,
      active: model.sheet.name,
      delayMs: 150,
    })
    setTimeout(() => {
      void model.syncAllFormulasAsync(yieldToMain).then(() => {
        if (getModel() === model) rendererRef?.requestDraw()
      })
    }, 150)
  }

  const adopt = (workbook: Workbook, options: { persist?: boolean; message?: string } = {}) => {
    const model = getModel()
    pendingImport = null
    cancelFindScan()
    cancelDupScan()
    autosaveSuspended = options.persist === false
    if (autosaveSuspended) autosaver?.cancel()
    model.reset(workbook)
    scheduleFormulaSync(model)
    if (rendererRef) rendererRef.pointRange = null
    rendererRef?.setZoom(1)
    rendererRef?.setScroll(0, 0)
    set({
      zoom: 1,
      edit: null,
      contextMenu: null,
      formatPainter: null,
      filterMenu: null,
      compare: null,
      compareDraft: null,
      ringLayoutDraft: null,
      dup: null,
      importDialog: null,
      linkDraft: null,
      linkHistory: [],
      editPointing: false,
      find: { ...get().find, open: false, matches: [], index: 0, searching: false },
    })
    if (options.persist !== false) {
      // 大文档导入后把首次自动存档推迟一点，避免和首屏绘制、公式后台同步抢主线程
      const cells = workbook.sheets.reduce((total, sheet) => total + sheet.cells.size, 0)
      autosaver?.schedule(cells > 300_000 ? 4000 : 1200)
    } else autosaver?.cancel()
    if (options.message) notify(options.message)
  }

  const importSource = (source: Workbook, dialog: ImportDialogState) => {
    if (dialog.append) {
      const ids = source.sheets.map((sheet) => sheet.id)
      const added = getModel().appendWorkbook(source, ids)
      if (!added.length) {
        notify('没有可追加的工作表')
        return
      }
      getModel().setActiveSheet(added[0].id)
      rendererRef?.setScroll(0, 0)
      scheduleFormulaSync(getModel())
      notify(`已追加 ${added.length} 个工作表`)
      return
    }
    if (!source.sheets.length) {
      notify('没有可导入的工作表')
      return
    }
    adopt(source, {
      message: `已导入 ${dialog.title} · ${source.sheets.length} 个工作表`,
    })
  }

  return {
    rev: 0,
    ready: false,
    activeSheetId: '',
    selection: { ranges: [singleCellRange(0, 0)], active: { r: 0, c: 0 }, anchor: { r: 0, c: 0 } },
    zoom: 1,
    theme: initialTheme(),
    edit: null,
    saveState: 'idle',
    loading: null,
    loadingProgress: null,
    loadingCancelable: false,
    toast: null,
    find: {
      open: false,
      query: '',
      replace: '',
      caseSensitive: false,
      wholeCell: false,
      matches: [],
      index: 0,
      showAll: false,
      searching: false,
    },
    contextMenu: null,
    formatPainter: null,
    filterMenu: null,
    compare: null,
    compareDraft: null,
    ringLayoutDraft: null,
    dup: null,
    importDialog: null,
    linkDraft: null,
    linkHistory: [],
    editPointing: false,

    // ------------------------------------------------------------------ 选区

    selectCell: (r, c, opts = {}) => {
      getModel().setSelection(r, c, opts)
      rendererRef?.ensureVisible(r, c)
    },

    selectFullRange: (range, opts = {}) => {
      getModel().selectRange(range, opts)
      rendererRef?.ensureVisible(range.r1, range.c1)
    },

    selectCols: (c1, c2) => {
      getModel().selectCols(c1, c2)
    },

    selectRows: (r1, r2) => {
      getModel().selectRows(r1, r2)
    },

    selectAll: () => {
      getModel().selectAll()
    },

    jumpTo: (label) => {
      const parts = label.split(':')
      const p1 = parseCellLabel(parts[0])
      if (!p1) {
        notify('请输入有效的单元格地址，例如 B12 或 A1:C8')
        return
      }
      const p2 = parts[1] ? parseCellLabel(parts[1]) : p1
      if (!p2) {
        notify('范围地址无效')
        return
      }
      const range = normRange(p1.r, p1.c, p2.r, p2.c)
      getModel().selectRange(range)
      rendererRef?.ensureVisible(range.r1, range.c1)
    },

    moveActive: (dr, dc, extend = false) => {
      const model = getModel()
      const active = model.selection.active
      let pos = model.normalizePos(active.r + dr, active.c + dc)
      // 跳过被筛选隐藏的行
      if (dr !== 0 && model.sheet.rowAxis.isHidden(pos.r)) {
        const step = dr > 0 ? 1 : -1
        let r = pos.r
        while (
          r > 0 &&
          r < MAX_ROWS - 1 &&
          model.sheet.rowAxis.isHidden(r)
        ) {
          r += step
        }
        pos = model.normalizePos(r, pos.c)
      }
      model.setSelection(pos.r, pos.c, { extend })
      rendererRef?.ensureVisible(pos.r, pos.c)
    },

    setZoom: (zoom) => {
      const next = clamp(Math.round(zoom * 100) / 100, 0.5, 2)
      rendererRef?.setZoom(next)
      set({ zoom: next })
    },

    zoomAt: (zoom, x, y) => {
      const next = clamp(Math.round(zoom * 100) / 100, 0.5, 2)
      rendererRef?.zoomAt(next, x, y)
      set({ zoom: next })
    },

    toggleTheme: () => {
      const theme: ThemeName = get().theme === 'light' ? 'dark' : 'light'
      applyThemeToDom(theme)
      set({ theme })
      rendererRef?.setTheme(readGridTheme())
    },

    // ------------------------------------------------------------------ 编辑

    startEdit: (r, c, seed, source = 'cell') => {
      const model = getModel()
      const pos = model.normalizePos(r, c)
      const existing = model.inputOf(model.sheet, pos.r, pos.c)
      const value = seed !== undefined ? seed : existing
      editSelection = { start: value.length, end: value.length }
      set({
        edit: {
          r: pos.r,
          c: pos.c,
          value,
          initial: existing,
          source,
        },
        contextMenu: null,
        editPointing: false,
      })
      rendererRef?.ensureVisible(pos.r, pos.c)
    },

    updateEdit: (value) => {
      const edit = get().edit
      if (!edit) return
      set({ edit: { ...edit, value } })
    },

    setEditPointing: (pointing) => {
      if (get().editPointing !== pointing) set({ editPointing: pointing })
    },

    insertReference: (ref) => {
      const edit = get().edit
      if (!edit) return null
      const value = edit.value
      const start = Math.max(0, Math.min(editSelection?.start ?? value.length, value.length))
      const end = Math.max(start, Math.min(editSelection?.end ?? start, value.length))
      const next = value.slice(0, start) + ref + value.slice(end)
      const caret = start + ref.length
      editSelection = { start: caret, end: caret }
      get().updateEdit(next)
      emitEditCaret(caret)
      return caret
    },

    commitEdit: (move = 'down') => {
      const edit = get().edit
      if (!edit) return
      const model = getModel()
      editSelection = null
      set({ edit: null, editPointing: false })
      if (rendererRef) rendererRef.pointRange = null
      const sheet = model.sheet
      if (edit.value !== edit.initial) {
        model.setCellInput(sheet, edit.r, edit.c, edit.value)
      }
      if (move !== 'none') {
        const dr = move === 'down' ? 1 : move === 'up' ? -1 : 0
        const dc = move === 'right' ? 1 : move === 'left' ? -1 : 0
        const pos = model.normalizePos(edit.r + dr, edit.c + dc)
        model.setSelection(pos.r, pos.c)
        rendererRef?.ensureVisible(pos.r, pos.c)
      }
      rendererRef?.canvas.focus()
    },

    cancelEdit: () => {
      editSelection = null
      set({ edit: null, editPointing: false })
      if (rendererRef) rendererRef.pointRange = null
      rendererRef?.canvas.focus()
    },

    // ------------------------------------------------------------------ 剪贴板

    copySelection: (cut = false) => {
      if (get().edit) get().commitEdit('none')
      const model = getModel()
      const sheet = model.sheet
      const range = model.primaryRange
      const plain = rangeToTSV(model, sheet, range)
      const html = rangeToHTML(model, sheet, range)
      model.clipboard = {
        sheetId: sheet.id,
        range,
        matrix: captureRange(sheet, range),
        plain,
      }
      model.cutRange = cut ? { sheetId: sheet.id, range } : null
      rendererRef?.requestDraw()
      void writeSystemClipboard(plain, html)
      notify(cut ? '已剪切到剪贴板' : '已复制到剪贴板')
    },

    pasteFromText: (text) => {
      if (!text) return
      if (get().edit) get().commitEdit('none')
      const model = getModel()
      const sheet = model.sheet
      const internal =
        model.clipboard &&
        normalizeClipboardText(model.clipboard.plain) === normalizeClipboardText(text)

      let source: (Cell | null)[][]
      if (internal && model.clipboard) {
        source = model.clipboard.matrix.map((row) => row.map((cell) => (cell ? { ...cell } : null)))
      } else {
        const delimiter = text.includes('\t') ? '\t' : ','
        const rows = parseDelimited(text, delimiter)
        source = rows.map((row) =>
          row.map((field) => {
            if (field === '') return null
            const parsed = parseInput(field)
            if (!parsed.cell) return null
            const cell: Cell = { ...parsed.cell }
            if (parsed.style) {
              cell.s = model.workbook.styles.intern(mergeStyle({}, parsed.style))
            }
            return cell
          }),
        )
      }
      if (!source.length) return

      const srcRows = source.length
      const srcCols = Math.max(1, ...source.map((row) => row.length))
      const selected = model.primaryRange
      const active = model.selection.active
      const targetRows = Math.max(1, selected.r2 - active.r + 1)
      const targetCols = Math.max(1, selected.c2 - active.c + 1)
      const repeatY = Math.max(1, Math.ceil(targetRows / srcRows))
      const repeatX = Math.max(1, Math.ceil(targetCols / srcCols))

      const drafts = new Map<number, CellDraft>()
      let maxR = active.r
      let maxC = active.c
      const put = (r: number, c: number, cell: Cell | null) => {
        if (r < 0 || c < 0) return
        drafts.set(r * 16384 + c, { r, c, cell })
        if (r > maxR) maxR = r
        if (c > maxC) maxC = c
      }

      for (let ry = 0; ry < repeatY; ry++) {
        for (let rx = 0; rx < repeatX; rx++) {
          for (let sr = 0; sr < srcRows; sr++) {
            const row = source[sr]
            for (let sc = 0; sc < row.length; sc++) {
              const dr = ry * srcRows
              const dc = rx * srcCols
              put(
                active.r + dr + sr,
                active.c + dc + sc,
                copyCellForFill(row[sc] ?? null, dr, dc),
              )
            }
          }
        }
      }

      const cut = model.cutRange && model.cutRange.sheetId === sheet.id ? model.cutRange : null
      if (cut) {
        sheet.forEachInRange(cut.range, (r, c) => {
          if (!drafts.has(r * 16384 + c)) put(r, c, null)
        })
      }

      const cells = [...drafts.values()]
      if (!cells.length) return
      model.writeCells(sheet, cells, cut ? '剪切' : '粘贴')
      model.cutRange = null
      const range = normRange(active.r, active.c, maxR, maxC)
      model.selectRange(range)
      rendererRef?.ensureVisible(range.r1, range.c1)
      rendererRef?.canvas.focus()
    },

    clearSelection: (all = false) => {
      const model = getModel()
      const sheet = model.sheet
      for (const range of model.selection.ranges) {
        if (all) model.clearRange(sheet, range, false)
        else model.clearRange(sheet, range, true)
      }
      if (all) model.clearStyles(sheet, model.primaryRange)
      rendererRef?.requestDraw()
    },

    fillDown: () => {
      const model = getModel()
      const sheet = model.sheet
      const range = model.primaryRange
      if (range.r2 === range.r1) return
      const drafts: CellDraft[] = []
      for (let c = range.c1; c <= range.c2; c++) {
        const src = sheet.get(range.r1, c) ?? null
        for (let r = range.r1 + 1; r <= range.r2; r++) {
          drafts.push({ r, c, cell: copyCellForFill(src, r - range.r1, 0) })
        }
      }
      model.writeCells(sheet, drafts, '向下填充')
    },

    fillRight: () => {
      const model = getModel()
      const sheet = model.sheet
      const range = model.primaryRange
      if (range.c2 === range.c1) return
      const drafts: CellDraft[] = []
      for (let r = range.r1; r <= range.r2; r++) {
        const src = sheet.get(r, range.c1) ?? null
        for (let c = range.c1 + 1; c <= range.c2; c++) {
          drafts.push({ r, c, cell: copyCellForFill(src, 0, c - range.c1) })
        }
      }
      model.writeCells(sheet, drafts, '向右填充')
    },

    autoFill: (target) => {
      const model = getModel()
      const sheet = model.sheet
      const source = model.primaryRange
      const drafts = computeFill(source, target, (r, c) => sheet.get(r, c) ?? null)
      if (!drafts.length) return
      model.writeCells(sheet, drafts, '自动填充')
      const union = normRange(
        Math.min(source.r1, target.r1),
        Math.min(source.c1, target.c1),
        Math.max(source.r2, target.r2),
        Math.max(source.c2, target.c2),
      )
      model.selectRange(union)
    },

    // ------------------------------------------------------------------ 格式

    toggleInline: (prop) => {
      const model = getModel()
      const style = model.styleOf(model.sheet, model.selection.active.r, model.selection.active.c)
      model.applyStyle(model.primaryRange, { [prop]: !style[prop] }, '设置字体样式')
    },

    setStylePatch: (patch, label = '设置格式') => {
      const model = getModel()
      model.applyStyle(model.primaryRange, patch, label)
    },

    setNumberFormat: (fmt) => {
      const model = getModel()
      model.applyStyle(
        model.primaryRange,
        { numFmt: fmt === 'general' ? undefined : fmt },
        '设置数字格式',
      )
    },

    applyBorder: (mode) => {
      const model = getModel()
      model.applyBorders(model.primaryRange, mode)
    },

    clearFormatting: () => {
      const model = getModel()
      for (const range of model.selection.ranges) {
        model.clearStyles(model.sheet, range)
      }
    },

    toggleFormatPainter: () => {
      if (get().formatPainter) {
        set({ formatPainter: null })
        notify('已关闭格式刷')
        return
      }
      const model = getModel()
      const active = model.selection.active
      set({
        formatPainter: { ...model.styleOf(model.sheet, active.r, active.c) },
        ringLayoutDraft: null,
        contextMenu: null,
      })
      notify('格式刷已启用：点击目标单元格应用格式')
    },

    applyFormatPainterAt: (r, c) => {
      const painter = get().formatPainter
      if (!painter) return false
      const model = getModel()
      const pos = model.normalizePos(r, c)
      model.applyStyle(singleCellRange(pos.r, pos.c), painter, '格式刷')
      set({ formatPainter: null })
      notify('已应用格式')
      return true
    },

    applyFormatPainterRange: (range) => {
      const painter = get().formatPainter
      if (!painter) return
      const model = getModel()
      model.applyStyle(range, painter, '格式刷')
      set({ formatPainter: null })
      const cells = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
      notify(`已应用格式到 ${cells} 个单元格`)
    },

    setTextColor: (color) => {
      const model = getModel()
      model.applyStyle(model.primaryRange, { color }, '设置文字颜色')
    },

    setFillColor: (color) => {
      const model = getModel()
      model.applyStyle(model.primaryRange, { bg: color }, '设置填充颜色')
    },

    mergeCells: () => {
      commitPending()
      const model = getModel()
      const range = model.primaryRange
      if (range.r1 === range.r2 && range.c1 === range.c2) {
        notify('请先选择多个单元格')
        return
      }
      model.mergeRange(range)
    },

    unmergeCells: () => {
      commitPending()
      const model = getModel()
      model.unmergeRange(model.primaryRange)
    },

    setColWidth: (col, width) => {
      getModel().setColWidth(col, width)
    },

    setColWidths: (cols, width) => {
      getModel().setColWidths(cols, width)
    },

    setRowHeight: (row, height) => {
      getModel().setRowHeight(row, height)
    },

    setRowHeights: (rows, height) => {
      getModel().setRowHeights(rows, height)
    },

    autoFitColumn: (col) => {
      const model = getModel()
      const renderer = rendererRef
      if (!renderer) return
      const sheet = model.sheet
      const used = sheet.usedBounds()
      const max = Math.min(used.maxRow, 20_000)
      let width = 44
      for (let r = 0; r <= max; r++) {
        const cell = sheet.get(r, col)
        if (!cell) continue
        const style = model.workbook.styles.get(cell.s)
        const text = model.displayText(sheet, r, col)
        if (!text) continue
        const w = renderer.measureDisplayWidth(text, style.fontSize ?? 13, style.bold)
        if (w + 18 > width) width = w + 18
      }
      model.setColWidth(col, Math.max(36, Math.min(480, Math.round(width))), true)
    },

    autoFitRow: (row) => {
      const model = getModel()
      const renderer = rendererRef
      if (!renderer) return
      const sheet = model.sheet
      const used = sheet.usedBounds()
      const max = Math.min(used.maxCol, 500)
      let lines = 1
      for (let c = 0; c <= max; c++) {
        const cell = sheet.get(row, c)
        if (!cell) continue
        const style = model.workbook.styles.get(cell.s)
        if (!style.wrap) continue
        const text = model.displayText(sheet, row, c)
        if (!text) continue
        const colWidth = Math.max(24, sheet.colAxis.size(c) - 14)
        const textWidth = renderer.measureDisplayWidth(text, style.fontSize ?? 13, style.bold)
        lines = Math.max(lines, Math.ceil(textWidth / colWidth))
      }
      model.setRowHeight(row, Math.min(400, 10 + lines * 17), true)
    },

    freezeAtActive: () => {
      const model = getModel()
      const active = model.selection.active
      if (active.r === 0 && active.c === 0) {
        notify('请把活动单元格移到要冻结的位置下方/右侧')
        return
      }
      model.setFreeze(active.r, active.c)
    },

    freezeFirstRow: () => {
      getModel().setFreeze(1, getModel().sheet.freezeCols)
    },

    unfreeze: () => {
      getModel().setFreeze(0, 0)
    },

    // ------------------------------------------------------------------ 结构

    insertRows: (where) => {
      commitPending()
      const model = getModel()
      const range = model.primaryRange
      const count = Math.min(1000, range.r2 - range.r1 + 1)
      model.insertRows(where === 'above' ? range.r1 : range.r2 + 1, count)
    },

    insertCols: (where) => {
      commitPending()
      const model = getModel()
      const range = model.primaryRange
      const count = Math.min(1000, range.c2 - range.c1 + 1)
      model.insertCols(where === 'left' ? range.c1 : range.c2 + 1, count)
    },

    deleteRows: () => {
      commitPending()
      const model = getModel()
      const range = model.primaryRange
      const count = Math.min(1000, range.r2 - range.r1 + 1)
      model.deleteRows(range.r1, count)
      model.setSelection(range.r1, model.selection.active.c)
    },

    deleteCols: () => {
      commitPending()
      const model = getModel()
      const range = model.primaryRange
      const count = Math.min(1000, range.c2 - range.c1 + 1)
      model.deleteCols(range.c1, count)
      model.setSelection(model.selection.active.r, range.c1)
    },

    hideRows: () => {
      commitPending()
      const model = getModel()
      const range = model.primaryRange
      const count = range.r2 - range.r1 + 1
      if (count > 100_000) {
        notify('选中行数过多，最多隐藏 100,000 行')
        return
      }
      const rows = Array.from({ length: count }, (_, i) => range.r1 + i)
      model.setRowsHidden(rows, true)
      notify(`已隐藏 ${count} 行`)
    },

    hideCols: () => {
      commitPending()
      const model = getModel()
      const range = model.primaryRange
      const count = range.c2 - range.c1 + 1
      if (count > 10_000) {
        notify('选中列数过多，最多隐藏 10,000 列')
        return
      }
      const cols = Array.from({ length: count }, (_, i) => range.c1 + i)
      model.setColsHidden(cols, true)
      notify(`已隐藏 ${count} 列`)
    },

    unhideRows: () => {
      commitPending()
      const model = getModel()
      const sheet = model.sheet
      const range = model.primaryRange
      const selected = [...sheet.manualHiddenRows].filter(
        (r) => r >= range.r1 && r <= range.r2,
      )
      const rows = selected.length ? selected : [...sheet.manualHiddenRows]
      if (!rows.length) {
        notify(sheet.rowAxis.hiddenCount ? '筛选隐藏的行请通过取消筛选恢复' : '当前没有隐藏行')
        return
      }
      model.setRowsHidden(rows, false)
      notify(`已取消隐藏 ${rows.length} 行`)
    },

    unhideCols: () => {
      commitPending()
      const model = getModel()
      const sheet = model.sheet
      const range = model.primaryRange
      const selected = [...sheet.manualHiddenCols].filter(
        (c) => c >= range.c1 && c <= range.c2,
      )
      const cols = selected.length ? selected : [...sheet.manualHiddenCols]
      if (!cols.length) {
        notify('当前没有隐藏列')
        return
      }
      model.setColsHidden(cols, false)
      notify(`已取消隐藏 ${cols.length} 列`)
    },

    sortSelection: (asc) => {
      commitPending()
      const model = getModel()
      if (!model.sortRange(model.primaryRange, model.selection.active.c, asc)) {
        notify('选中行数过多，最多支持 100,000 行排序')
      }
    },

    undo: () => {
      getModel().undo()
      rendererRef?.requestDraw()
    },

    redo: () => {
      getModel().redo()
      rendererRef?.requestDraw()
    },

    // ------------------------------------------------------------------ 筛选

    toggleFilter: () => {
      commitPending()
      const model = getModel()
      const sheet = model.sheet
      if (sheet.filterRange) {
        model.clearFilter()
        rendererRef?.clampScroll()
        set({ filterMenu: null })
        notify('已取消筛选')
        return
      }
      const used = sheet.usedBounds()
      if (used.rows < 2) {
        notify('没有可筛选的数据')
        return
      }
      const sel = model.primaryRange
      // 选中整列（点击 / 拖拽列头，含 Shift、Ctrl 多选）时只对选中的列开启筛选
      const wholeColumns = sel.r1 === 0 && sel.r2 === MAX_ROWS - 1
      // 选中整行或整表时没有列信息，回退到有内容区域
      const normalSelection =
        !wholeColumns &&
        sel.r2 > sel.r1 &&
        sel.r2 < MAX_ROWS - 1 &&
        sel.c2 < MAX_COLS - 1
      let range: Range
      if (wholeColumns) {
        range = { r1: 0, c1: sel.c1, r2: used.maxRow, c2: Math.min(sel.c2, used.maxCol) }
      } else if (normalSelection) {
        range = { ...sel }
      } else {
        range = { r1: 0, c1: 0, r2: used.maxRow, c2: used.maxCol }
      }
      // 跳过跨列表题行（例如合并后的标题）
      while (range.r1 < range.r2) {
        const merge = sheet.getMergeAt(range.r1, range.c1)
        if (merge && merge.c2 > range.c1) {
          range = { ...range, r1: merge.r2 + 1 }
        } else {
          break
        }
      }
      if (range.r2 - range.r1 < 1 || range.c2 < range.c1) {
        notify('没有可筛选的数据区域')
        return
      }
      model.setFilter(range)
      notify(
        range.c1 === range.c2
          ? `已开启筛选：仅作用于 ${colLabel(range.c1)} 列，点击表头右侧的漏斗按钮设置条件`
          : '已开启筛选：点击表头右侧的漏斗按钮设置条件',
      )
    },

    openFilterMenu: (col, x, y) => {
      const model = getModel()
      const sheet = model.sheet
      const filter = sheet.filterRange
      if (!filter || col < filter.c1 || col > filter.c2) return
      const counts = new Map<string, number>()
      let truncated = false
      for (let r = filter.r1 + 1; r <= filter.r2; r++) {
        const text = model.displayText(sheet, r, col)
        const existing = counts.get(text)
        if (existing !== undefined) counts.set(text, existing + 1)
        else if (counts.size < 5000) counts.set(text, 1)
        else truncated = true
      }
      const values = [...counts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) =>
          a.value.localeCompare(b.value, 'zh-CN', { numeric: true, sensitivity: 'base' }),
        )
      const condition = sheet.filterConditions.get(col)
      const selected = condition
        ? values.filter((item) => condition.has(item.value)).map((item) => item.value)
        : values.map((item) => item.value)
      set({
        filterMenu: {
          col,
          x,
          y,
          values,
          selected,
          search: '',
          truncated,
        },
        contextMenu: null,
      })
    },

    updateFilterMenu: (patch) => {
      const menu = get().filterMenu
      if (!menu) return
      set({ filterMenu: { ...menu, ...patch } })
    },

    setFilterAll: () => {
      const menu = get().filterMenu
      if (!menu) return
      const all = menu.selected.length >= menu.values.length
      set({
        filterMenu: {
          ...menu,
          selected: all ? [] : menu.values.map((item) => item.value),
        },
      })
    },

    applyFilterMenu: () => {
      const menu = get().filterMenu
      if (!menu) return
      const model = getModel()
      const sheet = model.sheet
      const allSelected =
        menu.values.length > 0 && menu.selected.length >= menu.values.length
      if (allSelected) {
        model.setFilterCondition(menu.col, null)
      } else {
        model.setFilterCondition(menu.col, new Set(menu.selected))
      }
      set({ filterMenu: null })
      rendererRef?.clampScroll()
      const filter = sheet.filterRange
      if (!filter) return
      const active = model.selection.active
      if (sheet.rowAxis.isHidden(active.r)) {
        let target = -1
        for (let r = filter.r1 + 1; r <= filter.r2; r++) {
          if (!sheet.rowAxis.isHidden(r)) {
            target = r
            break
          }
        }
        if (target < 0) target = filter.r1
        model.setSelection(target, Math.min(active.c, filter.c2))
        rendererRef?.ensureVisible(target, active.c)
      }
    },

    clearColumnFilter: () => {
      const menu = get().filterMenu
      if (!menu) return
      getModel().setFilterCondition(menu.col, null)
      set({ filterMenu: null })
      rendererRef?.clampScroll()
      notify(`${colLabel(menu.col)} 列筛选已清除`)
    },

    closeFilterMenu: () => {
      if (get().filterMenu) set({ filterMenu: null })
    },

    // ------------------------------------------------------------------ 区域对比

    compareSelections: () => {
      const model = getModel()
      if (get().dup) get().closeDupCheck()
      const ranges = model.selection.ranges
      if (ranges.length >= 2) {
        runCompare(model.activeSheetId, ranges[0], model.activeSheetId, ranges[1])
        return
      }
      if (get().compareDraft) {
        get().confirmCompare()
        return
      }
      const range = ranges[0]
      if (!range) return
      set({
        compareDraft: { sheetId: model.activeSheetId, range: { ...range } },
        compare: null,
        ringLayoutDraft: null,
        linkDraft: null,
        filterMenu: null,
        contextMenu: null,
        find: { ...get().find, open: false },
      })
      notify('已选择区域 A，请切换到另一张工作表并框选相同大小的区域，然后点击“开始对比”')
    },

    confirmCompare: () => {
      const draft = get().compareDraft
      if (!draft) return
      const model = getModel()
      const rangeB = model.selection.ranges[0]
      if (!rangeB) {
        notify('请先在当前工作表框选区域 B')
        return
      }
      if (model.activeSheetId === draft.sheetId) {
        notify('请切换到另一张工作表并框选区域 B')
        return
      }
      runCompare(draft.sheetId, draft.range, model.activeSheetId, rangeB)
    },

    cancelCompare: () => {
      if (!get().compareDraft) return
      set({ compareDraft: null })
      notify('已取消区域对比')
    },

    closeCompare: () => {
      if (get().compare) set({ compare: null })
    },

    // ------------------------------------------------------------------ 环形方阵

    toggleRingLayout: () => {
      if (get().ringLayoutDraft) {
        set({ ringLayoutDraft: null })
        notify('已取消环形方阵')
        return
      }
      commitPending()
      const model = getModel()
      const range = model.primaryRange
      const count = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
      const size = squareSizeForCount(count)
      if (size === null) {
        notify('请先框选 N×N 个数据（例如 36 个数字对应 6×6）')
        return
      }
      set({
        ringLayoutDraft: { sheetId: model.activeSheetId, range: { ...range }, size },
        formatPainter: null,
        compareDraft: null,
        linkDraft: null,
        filterMenu: null,
        contextMenu: null,
        find: { ...get().find, open: false },
      })
      notify(`已记录 ${count} 个数据，请框选 ${size}×${size} 目标区域`)
    },

    finishRingLayout: (range) => {
      const draft = get().ringLayoutDraft
      if (!draft) return
      const model = getModel()
      if (model.activeSheetId !== draft.sheetId) {
        set({ ringLayoutDraft: null })
        notify('已取消环形方阵：请在源数据所在工作表框选目标区域')
        return
      }
      const rows = range.r2 - range.r1 + 1
      const cols = range.c2 - range.c1 + 1
      if (rows !== draft.size || cols !== draft.size) {
        notify(`目标区域需为 ${draft.size}×${draft.size}，当前为 ${rows}×${cols}`)
        return
      }
      commitPending()
      const sheet = model.sheet
      // 先读取全部源单元格，避免源区域与目标区域重叠时被覆盖
      const source: Array<{ r: number; c: number; cell: Cell | null }> = []
      for (let r = draft.range.r1; r <= draft.range.r2; r++) {
        for (let c = draft.range.c1; c <= draft.range.c2; c++) {
          const cell = sheet.get(r, c)
          source.push({ r, c, cell: cell ? { v: cell.v, f: cell.f, s: cell.s } : null })
        }
      }
      const layout = buildRingLayout(draft.size)
      const drafts = new Map<number, CellDraft>()
      const sourceStyleIds = new Map<number, number>()
      for (const item of layout) {
        const src = source[item.order]
        if (!src) continue
        const color = ringColor(item.ring)
        // 源区域按所属圈层着色，便于对应
        if (!sourceStyleIds.has(item.order)) {
          const baseStyle = model.workbook.styles.get(src.cell?.s)
          const styleId = model.workbook.styles.intern(mergeStyle(baseStyle, { bg: color }))
          sourceStyleIds.set(item.order, styleId)
          const cell: Cell | null = src.cell ? { ...src.cell, s: styleId } : { s: styleId }
          drafts.set(src.r * MAX_COLS + src.c, { r: src.r, c: src.c, cell })
        }
        const tr = range.r1 + item.r
        const tc = range.c1 + item.c
        const copied = copyCellForFill(src.cell, tr - src.r, tc - src.c)
        const baseStyle = model.workbook.styles.get(copied?.s)
        const styleId = model.workbook.styles.intern(mergeStyle(baseStyle, { bg: color }))
        const cell: Cell = copied ? { ...copied, s: styleId } : { s: styleId }
        drafts.set(tr * MAX_COLS + tc, { r: tr, c: tc, cell })
      }
      model.writeCells(sheet, [...drafts.values()], '环形方阵')
      model.selectRange(range)
      set({ ringLayoutDraft: null, contextMenu: null })
      rendererRef?.ensureVisible(range.r1, range.c1)
      rendererRef?.requestDraw()
      notify(`已生成 ${draft.size}×${draft.size} 环形方阵`)
    },

    cancelRingLayout: () => {
      if (!get().ringLayoutDraft) return
      set({ ringLayoutDraft: null })
      notify('已取消环形方阵')
    },

    // ------------------------------------------------------------------ 唯一值 / 重复值校验

    openDupCheck: (mode = 'duplicate') => {
      commitPending()
      const model = getModel()
      const sheet = model.sheet
      const bounds = sheet.usedBounds()
      if (!bounds.rows) {
        notify('当前工作表没有可校验的数据')
        return
      }
      const sel = model.primaryRange
      let range: Range
      if (sel.r1 === sel.r2 && sel.c1 === sel.c2) {
        // 只选中一个单元格时自动扩展到所在数据块，省掉手动框选
        range = detectDataRegion(sel.r1, sel.c1) ?? {
          r1: sel.r1,
          c1: sel.c1,
          r2: Math.max(sel.r1, bounds.maxRow),
          c2: Math.max(sel.c1, bounds.maxCol),
        }
      } else {
        // 整列 / 整行选择会带上巨大的空白范围，按内容边界裁剪
        range = {
          r1: sel.r1,
          c1: sel.c1,
          r2: Math.max(sel.r1, Math.min(sel.r2, bounds.maxRow)),
          c2: Math.max(sel.c1, Math.min(sel.c2, bounds.maxCol)),
        }
      }
      const state: DupCheckState = {
        open: true,
        sheetId: sheet.id,
        range,
        mode,
        scope: 'column',
        caseSensitive: false,
        trim: true,
        skipFirstRow: false,
        checking: true,
        analysis: null,
        docVersion: model.docVersion,
      }
      set({
        dup: state,
        contextMenu: null,
        filterMenu: null,
        compare: null,
        compareDraft: null,
        ringLayoutDraft: null,
        formatPainter: null,
        linkDraft: null,
        find: { ...get().find, open: false },
      })
      startDupScan(state, 0)
    },

    closeDupCheck: () => {
      cancelDupScan()
      if (get().dup) set({ dup: null })
      rendererRef?.requestDraw()
    },

    updateDupOptions: (patch) => {
      const current = get().dup
      if (!current) return
      startDupScan({ ...current, ...patch })
    },

    rescanDup: () => {
      const current = get().dup
      if (!current) return
      startDupScan({ ...current }, 0)
    },

    gotoDupCell: (r, c) => {
      const dup = get().dup
      if (!dup) return
      const model = getModel()
      if (model.activeSheetId !== dup.sheetId) model.setActiveSheet(dup.sheetId)
      model.selectRange(singleCellRange(r, c))
      rendererRef?.ensureVisible(r, c)
    },

    selectDupCells: () => {
      const dup = get().dup
      const marked = dup?.analysis?.marked ?? []
      if (!dup || !marked.length) {
        notify('没有可选择的标记单元格')
        return
      }
      const model = getModel()
      if (model.activeSheetId !== dup.sheetId) model.setActiveSheet(dup.sheetId)
      // 多选区数量有限，避免一次设置上千个区间拖慢渲染
      const limit = Math.min(marked.length, 200)
      model.selectRange(singleCellRange(marked[0].r, marked[0].c))
      for (let i = 1; i < limit; i++) {
        model.selectRange(singleCellRange(marked[i].r, marked[i].c), { add: true })
      }
      rendererRef?.ensureVisible(marked[0].r, marked[0].c)
      const total = dup.analysis?.markedCount ?? limit
      notify(
        total > limit
          ? `已选中前 ${limit} 个标记单元格（共 ${total} 个）`
          : `已选中 ${limit} 个标记单元格`,
      )
    },

    // ------------------------------------------------------------------ 关联字段

    beginLink: () => {
      commitPending()
      if (get().linkDraft) {
        set({ linkDraft: null })
        notify('已取消关联设置')
        return
      }
      const model = getModel()
      const sheet = model.sheet
      const range = model.selection.ranges[0]
      if (!range || range.c1 !== range.c2) {
        notify('请先框选单列作为关联字段')
        return
      }
      const bounds = sheet.usedBounds()
      if (!bounds.rows || range.r1 > bounds.maxRow) {
        notify('当前列没有可关联的数据')
        return
      }
      const source: LinkSide = {
        sheetId: sheet.id,
        col: range.c1,
        r1: range.r1,
        r2: Math.min(range.r2, bounds.maxRow),
      }
      if (get().dup) get().closeDupCheck()
      set({
        linkDraft: source,
        contextMenu: null,
        filterMenu: null,
        compare: null,
        compareDraft: null,
        ringLayoutDraft: null,
        formatPainter: null,
        find: { ...get().find, open: false },
      })
      notify('已选择源字段，请切换到另一张工作表并框选目标列')
    },

    confirmLink: () => {
      const draft = get().linkDraft
      if (!draft) return
      const model = getModel()
      const sheet = model.sheet
      if (sheet.id === draft.sheetId) {
        notify('请切换到另一张工作表并框选目标列')
        return
      }
      const range = model.selection.ranges[0]
      if (!range || range.c1 !== range.c2) {
        notify('目标字段也必须是单列')
        return
      }
      const bounds = sheet.usedBounds()
      if (!bounds.rows || range.r1 > bounds.maxRow) {
        notify('目标列没有可关联的数据')
        return
      }
      const target: LinkSide = {
        sheetId: sheet.id,
        col: range.c1,
        r1: range.r1,
        r2: Math.min(range.r2, bounds.maxRow),
      }
      const exists = model.workbook.links.some(
        (link) =>
          (sameLinkSide(link.a, draft) && sameLinkSide(link.b, target)) ||
          (sameLinkSide(link.a, target) && sameLinkSide(link.b, draft)),
      )
      set({ linkDraft: null })
      if (exists) {
        notify('该关联已经存在')
        return
      }
      model.addLink(draft, target)
      notify('关联已建立：Alt+点击字段可跳转，Alt+← 返回')
    },

    cancelLink: () => {
      if (!get().linkDraft) return
      set({ linkDraft: null })
    },

    removeLink: (id) => {
      if (getModel().removeLink(id)) notify('关联已删除')
    },

    navigateLink: (r, c) => {
      const model = getModel()
      const hit = model.lookupLinks(model.activeSheetId, r, c)[0]
      if (!hit || !hit.cells.length) return false
      const before = { sheetId: model.activeSheetId, selection: selectionSnapshot(model) }
      const first = hit.cells[0]
      if (hit.targetSheetId !== model.activeSheetId) model.setActiveSheet(hit.targetSheetId)
      model.selectRange(singleCellRange(first.r, first.c))
      for (let i = 1; i < hit.cells.length; i++) {
        model.selectRange(singleCellRange(hit.cells[i].r, hit.cells[i].c), { add: true })
      }
      rendererRef?.ensureVisible(first.r, first.c)
      set({ linkHistory: [...get().linkHistory.slice(-49), before] })
      notify(
        hit.cells.length > 1
          ? `已跳转，共 ${hit.cells.length} 处匹配`
          : `已跳转到 ${cellLabel(first.r, first.c)}`,
      )
      return true
    },

    navigateLinkBack: () => {
      const history = get().linkHistory
      if (!history.length) return false
      const last = history[history.length - 1]
      set({ linkHistory: history.slice(0, -1) })
      const model = getModel()
      if (last.sheetId !== model.activeSheetId) model.setActiveSheet(last.sheetId)
      model.restoreSelection(last.selection)
      rendererRef?.ensureVisible(last.selection.active.r, last.selection.active.c)
      return true
    },

    // ------------------------------------------------------------------ 工作表

    addSheet: () => {
      getModel().addSheet()
      rendererRef?.setScroll(0, 0)
    },

    removeSheet: (id) => {
      if (!getModel().removeSheet(id)) {
        notify('至少需要保留一个工作表')
        return
      }
      rendererRef?.setScroll(0, 0)
      const draft = get().linkDraft
      const compare = get().compare
      const compareDraft = get().compareDraft
      const ringDraft = get().ringLayoutDraft
      if (get().dup?.sheetId === id) get().closeDupCheck()
      set({
        linkDraft: draft?.sheetId === id ? null : draft,
        linkHistory: get().linkHistory.filter((jump) => jump.sheetId !== id),
        compareDraft: compareDraft?.sheetId === id ? null : compareDraft,
        ringLayoutDraft: ringDraft?.sheetId === id ? null : ringDraft,
        compare:
          compare && (compare.aSheetId === id || compare.bSheetId === id) ? null : compare,
      })
    },

    renameSheet: (id, name) => {
      getModel().renameSheet(id, name)
    },

    reorderSheet: (from, to) => {
      getModel().moveSheet(from, to)
    },

    setSheetColor: (id, color) => {
      getModel().setSheetColor(id, color)
    },

    selectSheet: (id) => {
      const switchStart = perfNow()
      const model = getModel()
      const from = model.sheet
      const target = model.workbook.sheetById(id)
      if (target && id === model.activeSheetId) {
        // 点击已经选中的工作表：保留当前选区、滚动位置和编辑状态，不要跳回 A1
        if (get().formatPainter) set({ formatPainter: null })
        set({ filterMenu: null, contextMenu: null })
        rendererRef?.requestDraw()
        return
      }
      perfLog('switch: start', {
        from: from?.name,
        to: target?.name,
        cells: target?.cells.size ?? 0,
        formulas: target?.formulaCount ?? 0,
        hiddenRows: target?.rowAxis.hiddenCount ?? 0,
        findOpen: get().find.open,
        findMatches: get().find.matches.length,
        compareOpen: Boolean(get().compare?.open),
        links: model.workbook.links.length,
      })
      if (get().edit) {
        const commitStart = perfNow()
        get().commitEdit('none')
        perfLogIfSlow('switch: commitEdit', commitStart, 2)
      }
      if (get().formatPainter) set({ formatPainter: null })
      if (get().ringLayoutDraft) set({ ringLayoutDraft: null })
      // 校验结果只针对某一张工作表，切换工作表时关闭
      if (get().dup) get().closeDupCheck()
      // 跨表对比保留：切到对比涉及的另一张表时继续显示差异
      const compare = get().compare
      const keepCompare =
        compare && (compare.aSheetId === id || compare.bSheetId === id) ? compare : null
      set({ filterMenu: null, compare: keepCompare })
      const setActiveStart = perfNow()
      model.setActiveSheet(id)
      perfLogIfSlow('switch: model.setActiveSheet', setActiveStart, 2, {
        to: model.sheet.name,
        cells: model.sheet.cells.size,
      })
      const scrollStart = perfNow()
      rendererRef?.setScroll(0, 0)
      perfLogIfSlow('switch: setScroll', scrollStart, 2)
      const find = get().find
      if (find.open && find.query) {
        const findStart = perfNow()
        startFindScan(find, 0)
        perfLogIfSlow('switch: find rescan', findStart, 1, {
          sheet: model.sheet.name,
          previousMatches: find.matches.length,
        })
      }
      perfLogDuration('switch: done(sync)', switchStart, {
        to: model.sheet.name,
        cells: model.sheet.cells.size,
        hiddenRows: model.sheet.rowAxis.hiddenCount,
      })
      requestAnimationFrame(() => {
        perfLog('switch: first frame after', {
          to: model.sheet.name,
          sinceStartMs: Math.round(perfNow() - switchStart),
        })
      })
    },

    // ------------------------------------------------------------------ 文件

    newBlank: () => {
      commitPending()
      set({ loading: '正在新建工作簿…', loadingProgress: null, loadingCancelable: false })
      setTimeout(() => {
        try {
          adopt(new Workbook(true), { message: '已新建空白工作簿' })
        } finally {
          set({ loading: null })
        }
      }, 30)
    },

    loadSample: () => {
      commitPending()
      set({ loading: '正在载入示例…', loadingProgress: null, loadingCancelable: false })
      setTimeout(() => {
        try {
          adopt(createSampleWorkbook(), { message: '已载入示例工作簿' })
        } finally {
          set({ loading: null })
        }
      }, 30)
    },

    generateBenchmark: () => {
      set({
        loading: '正在生成 200,000 行 × 6 列测试数据…',
        loadingProgress: null,
        loadingCancelable: false,
      })
      setTimeout(() => {
        try {
          const wb = createBenchmarkWorkbook(200_000)
          adopt(wb, { persist: false, message: '压测数据已生成（不参与自动保存），试试滚动' })
        } finally {
          set({ loading: null })
        }
      }, 40)
    },

    openXlsxBuffer: (buffer, fileName) => {
      commitPending()
      const token = ++xlsxImportToken
      disposeXlsxSession(activeXlsxSession)
      pendingImport = null
      xlsxAbort?.abort()
      const controller = new AbortController()
      xlsxAbort = controller
      set({
        loading: `正在读取 ${fileName}…`,
        loadingProgress: null,
        loadingCancelable: true,
        importDialog: null,
      })
      setTimeout(async () => {
        let session: XlsxImportSession | null = null
        try {
          session = await XlsxImportSession.open(buffer, controller.signal, (progress) => {
            if (token !== xlsxImportToken) return
            set({
              loading: formatProgress(`正在解析 ${progress.sheet || fileName}…`, progress.ratio),
              loadingProgress: progress.ratio,
              loadingCancelable: true,
            })
          })
          if (token !== xlsxImportToken) {
            session.dispose()
            return
          }
          activeXlsxSession = session
          pendingImport = { kind: 'xlsx', session }
          set({
            importDialog: {
              title: fileName,
              kind: 'xlsx',
              items: session.sheets.map((sheet) => ({
                key: sheet.name,
                name: sheet.name,
                rows: sheet.rows,
                cols: sheet.cols,
              })),
              selected: session.sheets.map((sheet) => sheet.name),
              append: false,
            },
            contextMenu: null,
            formatPainter: null,
            compare: null,
            compareDraft: null,
            ringLayoutDraft: null,
            filterMenu: null,
            loading: null,
            loadingProgress: null,
            loadingCancelable: false,
          })
        } catch (err) {
          session?.dispose()
          if (err instanceof ImportCancelledError) return
          console.error(err)
          if (token === xlsxImportToken) notify('文件解析失败，仅支持 .xlsx 格式')
        } finally {
          if (xlsxAbort === controller) xlsxAbort = null
          if (token === xlsxImportToken) {
            set({ loading: null, loadingProgress: null, loadingCancelable: false })
          }
        }
      }, 30)
    },

    openCsvFiles: (files) => {
      commitPending()
      if (!files.length) return
      const title = files.length === 1 ? files[0].name : `${files.length} 个 CSV 文件`
      set({ loading: `正在解析 ${title}…`, loadingProgress: null, loadingCancelable: false })
      setTimeout(async () => {
        try {
          const entries: CsvImportEntry[] = []
          for (let index = 0; index < files.length; index++) {
            const file = files[index]
            const text = decodeCsvBytes(new Uint8Array(await file.arrayBuffer()))
            const baseName = file.name.replace(/\.[^.]+$/, '').trim() || `CSV ${index + 1}`
            const workbook = importCSV(text, baseName)
            const sheet = workbook.sheets[0]
            const bounds = sheet.usedBounds()
            entries.push({
              key: String(index),
              name: sheet.name,
              rows: bounds.rows,
              cols: bounds.cols,
              workbook,
              sheetId: sheet.id,
            })
          }
          pendingImport = { kind: 'csv', entries }
          set({
            importDialog: {
              title,
              kind: 'csv',
              items: entries.map(({ key, name, rows, cols }) => ({ key, name, rows, cols })),
              selected: entries.map((entry) => entry.key),
              append: false,
            },
            contextMenu: null,
            formatPainter: null,
            compare: null,
            compareDraft: null,
            ringLayoutDraft: null,
            filterMenu: null,
          })
        } catch (err) {
          console.error(err)
          notify('CSV 解析失败')
        } finally {
          set({ loading: null })
        }
      }, 30)
    },

    toggleImportItem: (key) => {
      const dialog = get().importDialog
      if (!dialog) return
      const selected = dialog.selected.includes(key)
        ? dialog.selected.filter((item) => item !== key)
        : [...dialog.selected, key]
      set({ importDialog: { ...dialog, selected } })
    },

    setAllImportItems: (selected) => {
      const dialog = get().importDialog
      if (!dialog) return
      set({
        importDialog: {
          ...dialog,
          selected: selected ? dialog.items.map((item) => item.key) : [],
        },
      })
    },

    setImportAppend: (append) => {
      const dialog = get().importDialog
      if (!dialog || dialog.append === append) return
      set({ importDialog: { ...dialog, append } })
    },

    confirmImport: () => {
      const dialog = get().importDialog
      const pending = pendingImport
      if (!dialog || !pending || !dialog.selected.length) return
      const selected = new Set(dialog.selected)

      if (pending.kind === 'csv') {
        pendingImport = null
        set({ importDialog: null })
        const source = new Workbook(false)
        for (const entry of pending.entries) {
          if (!selected.has(entry.key)) continue
          appendSheets(source, entry.workbook, [entry.sheetId])
        }
        importSource(source, dialog)
        return
      }

      const session = pending.session
      const token = ++xlsxImportToken
      activeXlsxSession = session
      set({
        importDialog: null,
        loading: '正在解析选中的工作表…',
        loadingProgress: 0,
        loadingCancelable: true,
      })

      const report = (label: string, ratio: number) => {
        if (token !== xlsxImportToken) return
        set({
          loading: formatProgress(label, ratio),
          loadingProgress: ratio,
          loadingCancelable: true,
        })
      }

      void (async () => {
        try {
          const names = dialog.items
            .filter((item) => selected.has(item.key))
            .map((item) => item.name)
          const data: ColumnarWorkbookData = await session.parse(names, (progress: XlsxImportProgress) => {
            report(`正在解析 ${progress.sheet || dialog.title}…`, progress.ratio)
          })
          if (token !== xlsxImportToken) return

          set({ loading: '正在重建工作簿…', loadingProgress: 0 })
          const source = await workbookFromColumnarAsync(data, new Set(names), {
            chunkSize: 20_000,
            yieldToMain,
            isCancelled: () => token !== xlsxImportToken,
            onProgress: (ratio) => report('正在重建工作簿…', ratio),
          })
          if (!source || token !== xlsxImportToken) return

          pendingImport = null
          disposeXlsxSession(session)
          importSource(source, dialog)
        } catch (err) {
          if (err instanceof ImportCancelledError) return
          console.error(err)
          if (token === xlsxImportToken) notify('xlsx 导入失败')
        } finally {
          if (token === xlsxImportToken) {
            set({ loading: null, loadingProgress: null, loadingCancelable: false })
          }
        }
      })()
    },

    closeImportDialog: () => {
      const pending = pendingImport
      pendingImport = null
      if (pending?.kind === 'xlsx') disposeXlsxSession(pending.session)
      set({ importDialog: null })
    },

    cancelLoading: () => {
      xlsxImportToken += 1
      xlsxAbort?.abort()
      xlsxAbort = null
      const pending = pendingImport
      pendingImport = null
      disposeXlsxSession(activeXlsxSession)
      if (pending?.kind === 'xlsx') disposeXlsxSession(pending.session)
      set({
        loading: null,
        loadingProgress: null,
        loadingCancelable: false,
        importDialog: null,
      })
    },

    exportXlsxFile: () => {
      commitPending()
      set({ loading: '正在生成 xlsx…', loadingProgress: null, loadingCancelable: false })
      setTimeout(async () => {
        try {
          const { exportXlsx } = await import('../io/xlsx')
          const bytes = exportXlsx(getModel())
          downloadFile(
            new Blob([bytes as unknown as BlobPart], {
              type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            }),
            `GridSheet-${fileStamp()}.xlsx`,
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          )
          notify('xlsx 已导出（包含公式与格式）')
        } catch (err) {
          console.error(err)
          notify('导出失败')
        } finally {
          set({ loading: null })
        }
      }, 30)
    },

    exportCsvFile: () => {
      commitPending()
      try {
        const text = buildCSV(getModel())
        downloadFile(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }), `GridSheet-${fileStamp()}.csv`, 'text/csv;charset=utf-8')
        notify('CSV 已导出')
      } catch (err) {
        console.error(err)
        notify('导出失败')
      }
    },

    saveNow: () => {
      commitPending()
      if (!autosaver) return
      void autosaver.flush().then(() => notify('已保存到本地浏览器'))
    },

    // ------------------------------------------------------------------ 查找

    openFind: () => {
      commitPending()
      if (get().dup) get().closeDupCheck()
      const find = get().find
      set({
        find: { ...find, open: true },
        contextMenu: null,
        formatPainter: null,
        compare: null,
        compareDraft: null,
        ringLayoutDraft: null,
        filterMenu: null,
      })
      // 重新打开时后台刷新当前工作表的匹配，避免读取旧结果
      if (find.query) startFindScan(find, 0)
    },

    closeFind: () => {
      cancelFindScan()
      set({ find: { ...get().find, open: false, showAll: false, searching: false } })
    },

    updateFind: (patch) => {
      const next = { ...get().find, ...patch }
      const searchChanged =
        patch.query !== undefined ||
        patch.caseSensitive !== undefined ||
        patch.wholeCell !== undefined
      if (!searchChanged) {
        // 只改替换内容时不应触发重新查找
        set({ find: next })
        return
      }
      startFindScan(next)
    },

    findNext: (dir = 1) => {
      const find = get().find
      if (find.searching) return
      if (!find.matches.length) {
        if (find.query) startFindScan(find, 0)
        return
      }
      gotoMatch(find.index + dir)
    },

    toggleFindAll: () => {
      const find = get().find
      const showAll = !find.showAll
      set({ find: { ...find, showAll } })
      if (showAll && find.query && !find.matches.length && !find.searching) {
        startFindScan(find, 0)
      }
    },

    gotoFindMatch: (index) => {
      gotoMatch(index)
    },

    replaceCurrent: () => {
      const find = get().find
      if (!find.query || !find.matches.length) return
      const match = find.matches[find.index]
      if (!match) return
      const model = getModel()
      const sheet = model.getSheet(match.sheetId)
      if (!sheet) return
      const raw = model.inputOf(sheet, match.r, match.c)
      if (!raw) return
      const pattern = new RegExp(escapeRegex(find.query), find.caseSensitive ? '' : 'gi')
      const next = raw.replace(pattern, find.replace)
      if (next !== raw) model.setCellInput(sheet, match.r, match.c, next)
      // 后台重新计算匹配，避免替换后同步扫描大表造成卡顿
      startFindScan(find, 0, find.index)
    },

    replaceAll: () => {
      const find = get().find
      if (!find.query || !find.matches.length) return
      const model = getModel()
      const pattern = new RegExp(escapeRegex(find.query), find.caseSensitive ? '' : 'gi')
      const perSheet = new Map<string, CellDraft[]>()
      let count = 0
      for (const match of find.matches) {
        const sheet = model.getSheet(match.sheetId)
        if (!sheet) continue
        const raw = model.inputOf(sheet, match.r, match.c)
        if (!raw) continue
        const next = raw.replace(pattern, find.replace)
        if (next === raw) continue
        const parsed = parseInput(next)
        if (!parsed.cell) continue
        const cell: Cell = { ...parsed.cell }
        const existing = sheet.get(match.r, match.c)
        if (parsed.style) {
          cell.s = model.workbook.styles.intern(
            mergeStyle(model.workbook.styles.get(existing?.s), parsed.style),
          )
        }
        let list = perSheet.get(match.sheetId)
        if (!list) {
          list = []
          perSheet.set(match.sheetId, list)
        }
        list.push({ r: match.r, c: match.c, cell })
        count++
      }
      for (const [sheetId, drafts] of perSheet) {
        const sheet = model.getSheet(sheetId)
        if (sheet) model.writeCells(sheet, drafts, '全部替换')
      }
      notify(`已替换 ${count} 处`)
      startFindScan(find, 0, 0)
    },

    // ------------------------------------------------------------------ 其他

    openContextMenu: (x, y) => {
      set({ contextMenu: { x, y } })
    },

    closeContextMenu: () => {
      if (get().contextMenu) set({ contextMenu: null })
    },

    notify,
  }
})

/** 启动：载入存档或示例数据，并挂上自动保存 */
export function bootstrapEditor(loaded?: LoadedDocument | null): EditorModel {
  const workbook = loaded?.workbook ?? createSampleWorkbook()
  const model = new EditorModel(workbook)
  modelRef = model
  if (loaded) {
    const index = clamp(loaded.activeSheetIndex, 0, workbook.sheets.length - 1)
    const sheet = workbook.sheets[index]
    if (sheet) model.activeSheetId = sheet.id
  }
  applyThemeToDom(useEditorStore.getState().theme)
  autosaver = new AutoSaver(model, (saveState) => useEditorStore.setState({ saveState }))
  model.onChange = () => {
    useEditorStore.setState((state) => ({
      rev: state.rev + 1,
      activeSheetId: model.activeSheetId,
      selection: selectionSnapshot(model),
    }))
  }
  model.onDocumentChange = () => {
    if (!autosaveSuspended) autosaver?.schedule()
  }
  // 示例 / 存档中的公式在首帧前完成一次计算
  model.syncAllFormulas()
  window.addEventListener('beforeunload', () => {
    if (!autosaveSuspended) void autosaver?.flush()
  })

  useEditorStore.setState({
    ready: true,
    activeSheetId: model.activeSheetId,
    selection: selectionSnapshot(model),
  })
  // 便于控制台调试 / 自动化测试
  ;(window as unknown as Record<string, unknown>).__gridsheet = {
    model,
    store: useEditorStore,
    getRenderer,
  }
  return model
}
