import type { Cell, CellStyle, NumberFormatId } from './types'

const EXCEL_EPOCH = Date.UTC(1899, 11, 30)
const DAY_MS = 86_400_000

export function dateToSerial(date: Date): number {
  return (
    (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()) -
      EXCEL_EPOCH) /
    DAY_MS
  )
}

export function serialToDate(serial: number): Date {
  const ms = Math.round(EXCEL_EPOCH + serial * DAY_MS)
  const d = new Date(ms)
  // 用 UTC 分量还原，避免本地时区把日期挪一天
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds())
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

export function formatGeneral(value: number): string {
  if (!Number.isFinite(value)) return value > 0 ? '∞' : value < 0 ? '-∞' : '#NUM!'
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1e11 || (abs < 1e-9 && abs > 0)) {
    return value.toExponential(5).replace(/(\.\d*?)0+e/, '$1e').replace(/\.e/, 'e')
  }
  let text = String(Math.round(value * 1e10) / 1e10)
  if (text.includes('e')) return value.toPrecision(11).replace(/\.?0+(e|$)/, '$1')
  return text
}

const intlCache = new Map<string, Intl.NumberFormat>()

function numberFormatter(key: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const cached = intlCache.get(key)
  if (cached) return cached
  const formatter = new Intl.NumberFormat('zh-CN', options)
  intlCache.set(key, formatter)
  return formatter
}

export function formatNumber(value: number, fmt: NumberFormatId | string | undefined): string {
  switch (fmt) {
    case 'number':
      return numberFormatter('number', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value)
    case 'integer':
      return numberFormatter('integer', { maximumFractionDigits: 0 }).format(value)
    case 'currency':
      return numberFormatter('currency', {
        style: 'currency',
        currency: 'CNY',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value)
    case 'percent':
      return numberFormatter('percent', {
        style: 'percent',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value)
    case 'scientific':
      return value.toExponential(6).replace(/(\.\d*?)0+e/, '$1e').replace(/\.e/, 'e')
    case 'date':
      return formatDate(value, false)
    case 'datetime':
      return formatDate(value, true)
    case 'time': {
      const frac = value < 0 ? 0 : value % 1
      const total = Math.round(frac * 86400)
      const h = Math.floor(total / 3600) % 24
      const m = Math.floor(total / 60) % 60
      const s = total % 60
      return `${pad2(h)}:${pad2(m)}:${pad2(s)}`
    }
    case 'text':
      return typeof value === 'string' ? value : String(value)
    default:
      return formatGeneral(value)
  }
}

function formatDate(serial: number, withTime: boolean): string {
  if (!Number.isFinite(serial)) return String(serial)
  const date = serialToDate(serial)
  const y = date.getFullYear()
  const m = date.getMonth() + 1
  const d = date.getDate()
  let out = `${y}/${m}/${d}`
  if (withTime) {
    out += ` ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  }
  return out
}

export function isDateText(text: string): boolean {
  return /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}([ T]\d{1,2}:\d{1,2}(:\d{1,2})?)?$/.test(text.trim())
}

export function isTimeText(text: string): boolean {
  return /^\d{1,2}:\d{1,2}(:\d{1,2})?$/.test(text.trim())
}

export function parseDateText(text: string): { serial: number; withTime: boolean } | null {
  const t = text.trim()
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/.exec(t)
  if (!m) return null
  const year = parseInt(m[1], 10)
  const month = parseInt(m[2], 10)
  const day = parseInt(m[3], 10)
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const hour = m[4] ? parseInt(m[4], 10) : 0
  const minute = m[5] ? parseInt(m[5], 10) : 0
  const second = m[6] ? parseInt(m[6], 10) : 0
  const serial = (Date.UTC(year, month - 1, day, hour, minute, second) - EXCEL_EPOCH) / DAY_MS
  return { serial: Math.round(serial * 86400) / 86400, withTime: Boolean(m[4]) }
}

export interface ParsedInput {
  /** null 表示清空单元格 */
  cell: Cell | null
  /** 需要合并进单元格样式的附加格式（如日期、百分比） */
  style?: Partial<CellStyle>
}

/**
 * 把用户在编辑器里输入的内容解析为单元格。
 * 支持：公式、数字、千分位、百分比、货币、日期、时间、布尔。
 */
export function parseInput(text: string): ParsedInput {
  if (text === '') return { cell: null }
  if (text.startsWith('=')) {
    if (text.length === 1) return { cell: { v: '=' } }
    return { cell: { f: text.slice(1) } }
  }
  const trimmed = text.trim()
  if (!trimmed) return { cell: { v: text } }
  const lower = trimmed.toLowerCase()
  if (lower === 'true') return { cell: { v: true } }
  if (lower === 'false') return { cell: { v: false } }

  if (/^[¥$€£]\s*-?[\d,]+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed.replace(/[¥$€£\s,]/g, ''))
    if (Number.isFinite(num)) return { cell: { v: num }, style: { numFmt: 'currency' } }
  }
  if (/^-?[\d,]+(\.\d+)?\s*%$/.test(trimmed)) {
    const num = Number(trimmed.replace(/[,%\s]/g, ''))
    if (Number.isFinite(num)) return { cell: { v: num / 100 }, style: { numFmt: 'percent' } }
  }
  if (/^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?([eE][+-]?\d+)?$/.test(trimmed)) {
    const num = Number(trimmed.replace(/,/g, ''))
    if (Number.isFinite(num)) return { cell: { v: num } }
  }
  if (/^-?0[xX][0-9a-fA-F]+$/.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return { cell: { v: num } }
  }

  if (isDateText(trimmed)) {
    const parsed = parseDateText(trimmed)
    if (parsed) {
      return {
        cell: { v: parsed.serial },
        style: { numFmt: parsed.withTime ? 'datetime' : 'date' },
      }
    }
  }
  if (isTimeText(trimmed)) {
    const parts = trimmed.split(':').map((x) => parseInt(x, 10))
    if (parts.length >= 2 && parts.every((x) => Number.isFinite(x))) {
      const serial = (parts[0] * 3600 + parts[1] * 60 + (parts[2] ?? 0)) / 86400
      return { cell: { v: serial }, style: { numFmt: 'time' } }
    }
  }
  return { cell: { v: text } }
}

/** 单元格的原始输入文本（公式带 =），用于编辑器 / 公式栏 */
export function cellInput(cell: Cell | undefined): string {
  if (!cell) return ''
  if (cell.f !== undefined) return '=' + cell.f
  if (cell.v === null || cell.v === undefined) return ''
  return String(cell.v)
}

/** 默认水平对齐：数字右对齐、布尔/错误居中、文本左对齐 */
export function defaultHAlign(cell: Cell | undefined, isNumber: boolean): 'left' | 'center' | 'right' {
  if (!cell) return 'left'
  if (cell.f !== undefined) return isNumber ? 'right' : 'left'
  if (typeof cell.v === 'number') return 'right'
  if (typeof cell.v === 'boolean') return 'center'
  return 'left'
}

export function mapExcelNumberFormat(format: string | undefined): NumberFormatId | undefined {
  if (!format) return undefined
  const f = format.replace(/\[[^\]]*\]/g, '').trim().toLowerCase()
  if (!f) return undefined
  if (/[ymd]/.test(f) || /h\s*:?\s*m/.test(f)) {
    if (/[ymd]/.test(f) && /h/.test(f)) return 'datetime'
    if (/[ymd]/.test(f)) return 'date'
    if (/h/.test(f)) return 'time'
  }
  if (f.includes('%')) return 'percent'
  if (/[¥$€£]/.test(f)) return 'currency'
  if (f.includes('e+') || f.includes('e-')) return 'scientific'
  if (f.includes('0.00') || /0\.0+/.test(f)) return 'number'
  if (f.includes('#,##0')) return 'integer'
  return undefined
}
