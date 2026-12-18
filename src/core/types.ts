/** 单元格合并 / 选区 / 样式等核心类型定义 */

export type CellValue = string | number | boolean | null

/**
 * 单元格存储结构：
 * - v: 字面值（数字、文本、布尔）
 * - f: 公式（不带前导 =）
 * - s: 样式 id（工作簿级样式表）
 * 注意：公式单元格不保存计算结果，计算结果由 HyperFormula 提供。
 */
export interface Cell {
  v?: string | number | boolean | null
  f?: string
  s?: number
}

export interface Pos {
  r: number
  c: number
}

/** 规范化区间：r1<=r2, c1<=c2 */
export interface Range {
  r1: number
  c1: number
  r2: number
  c2: number
}

export interface Selection {
  /** 主选区（活动单元格所在区间） */
  ranges: Range[]
  /** 活动单元格 */
  active: Pos
  /** 拖拽起点 */
  anchor: Pos
}

/** 关联字段的一侧：同一工作表中的某一列、若干行 */
export interface LinkSide {
  sheetId: string
  col: number
  r1: number
  r2: number
}

/** 两张表之间按字段值建立的关联（双向跳转） */
export interface SheetLink {
  id: string
  a: LinkSide
  b: LinkSide
}

export type HAlign = 'left' | 'center' | 'right'
export type VAlign = 'top' | 'middle' | 'bottom'
export type BorderStyle =
  | 'none'
  | 'hair'
  | 'thin'
  | 'medium'
  | 'thick'
  | 'double'
  | 'dashed'
  | 'dotted'
  | 'dashDot'
  | 'dashDotDot'
  | 'mediumDashed'

export interface BorderSide {
  style: BorderStyle
  color: string
}

export type Borders = {
  top?: BorderSide
  right?: BorderSide
  bottom?: BorderSide
  left?: BorderSide
}

export type NumberFormatId =
  | 'general'
  | 'number'
  | 'integer'
  | 'currency'
  | 'percent'
  | 'date'
  | 'datetime'
  | 'time'
  | 'scientific'
  | 'text'

export interface CellStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  fontSize?: number
  fontFamily?: string
  color?: string
  bg?: string
  hAlign?: HAlign
  vAlign?: VAlign
  wrap?: boolean
  borders?: Borders
  numFmt?: NumberFormatId
}

export interface UsedBounds {
  rows: number
  cols: number
  maxRow: number
  maxCol: number
}

export const MAX_ROWS = 1_048_576
export const MAX_COLS = 16_384
export const DEFAULT_COL_WIDTH = 104
export const DEFAULT_ROW_HEIGHT = 26
export const HEADER_WIDTH = 52
export const HEADER_HEIGHT = 30
export const MIN_COL_WIDTH = 24
export const MIN_ROW_HEIGHT = 18

export function key(r: number, c: number): number {
  return r * MAX_COLS + c
}

export function keyRow(k: number): number {
  return Math.floor(k / MAX_COLS)
}

export function keyCol(k: number): number {
  return k % MAX_COLS
}

export function normRange(r1: number, c1: number, r2: number, c2: number): Range {
  return {
    r1: Math.min(r1, r2),
    c1: Math.min(c1, c2),
    r2: Math.max(r1, r2),
    c2: Math.max(c1, c2),
  }
}

export function rangeContains(range: Range, r: number, c: number): boolean {
  return r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2
}

export function rangeContainsPos(range: Range, pos: Pos): boolean {
  return rangeContains(range, pos.r, pos.c)
}

export function rangesEqual(a: Range, b: Range): boolean {
  return a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2
}

export function singleCellRange(r: number, c: number): Range {
  return { r1: r, c1: c, r2: r, c2: c }
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

export function colLabel(c: number): string {
  // 0 -> A, 25 -> Z, 26 -> AA
  let s = ''
  let n = c + 1
  while (n > 0) {
    const m = (n - 1) % 26
    s = String.fromCharCode(65 + m) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

export function cellLabel(r: number, c: number): string {
  return colLabel(c) + (r + 1)
}

/**
 * 快速解析紧凑的 A1 地址（大写列字母 + 行号，不带 $）。
 * 用于 xlsx 导入热路径，避免逐格正则与二次解析。
 */
export function parseA1Ref(ref: string): Pos | null {
  const len = ref.length
  if (len < 2 || len > 10) return null
  let c = 0
  let i = 0
  for (; i < len; i++) {
    const code = ref.charCodeAt(i)
    if (code < 65 || code > 90) break
    c = c * 26 + (code - 64)
  }
  if (i === 0 || i === len) return null
  let r = 0
  for (; i < len; i++) {
    const code = ref.charCodeAt(i)
    if (code < 48 || code > 57) return null
    r = r * 10 + (code - 48)
  }
  if (r <= 0) return null
  return { r: r - 1, c: c - 1 }
}

export function parseCellLabel(label: string): Pos | null {
  const m = /^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$/.exec(label.trim())
  if (!m) return null
  const colText = m[1].toUpperCase()
  let c = 0
  for (let i = 0; i < colText.length; i++) c = c * 26 + (colText.charCodeAt(i) - 64)
  c -= 1
  const r = parseInt(m[2], 10) - 1
  if (!Number.isFinite(r) || r < 0 || r >= MAX_ROWS || c < 0 || c >= MAX_COLS) return null
  return { r, c }
}

export function rangeLabel(range: Range): string {
  if (range.r1 === range.r2 && range.c1 === range.c2) return cellLabel(range.r1, range.c1)
  return `${cellLabel(range.r1, range.c1)}:${cellLabel(range.r2, range.c2)}`
}
