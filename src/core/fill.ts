import type { Cell, Range } from './types'

export type FillDirection = 'down' | 'up' | 'right' | 'left'

export interface FillDraft {
  r: number
  c: number
  cell: Cell | null
}

/**
 * 公式相对引用平移：=A1+B$2 → 下移一行 =A2+B$2
 * 跳过字符串字面量，避免误改 "A1"。
 */
export function translateFormula(formula: string, dr: number, dc: number): string {
  if (!formula || (dr === 0 && dc === 0)) return formula
  const segments = formula.split(/("(?:[^"]|"")*")/g)
  for (let i = 0; i < segments.length; i++) {
    if (i % 2 === 1) continue // 字符串字面量，原样保留
    segments[i] = segments[i].replace(
      /(?<![A-Za-z0-9_$])(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})(?![A-Za-z0-9_(])/g,
      (match, colAbs: string, col: string, rowAbs: string, row: string) => {
        let c = 0
        const upper = col.toUpperCase()
        for (let k = 0; k < upper.length; k++) c = c * 26 + (upper.charCodeAt(k) - 64)
        let r = parseInt(row, 10)
        if (!colAbs) c += dc
        if (!rowAbs) r += dr
        if (r < 1 || c < 1) return '#REF!'
        return `${colAbs}${colLabelExport(c - 1)}${rowAbs}${r}`
      },
    )
  }
  return segments.join('')
}

function colLabelExport(c: number): string {
  let s = ''
  let n = c + 1
  while (n > 0) {
    const m = (n - 1) % 26
    s = String.fromCharCode(65 + m) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

function numericSeries(values: number[], count: number): number[] | null {
  if (values.length === 0) return null
  if (values.length === 1) {
    const step = 1
    return Array.from({ length: count }, (_, i) => values[0] + step * (i + 1))
  }
  const step = (values[values.length - 1] - values[0]) / (values.length - 1)
  for (let i = 1; i < values.length; i++) {
    if (Math.abs(values[i] - values[i - 1] - step) > 1e-9 * Math.max(1, Math.abs(step))) return null
  }
  const last = values[values.length - 1]
  return Array.from({ length: count }, (_, i) => last + step * (i + 1))
}

interface TextPattern {
  prefix: string
  suffix: string
  numbers: number[]
}

function textPattern(values: string[]): TextPattern | null {
  let pattern: TextPattern | null = null
  for (const value of values) {
    const m = /^(.*?)(\d+)(\D*)$/.exec(value)
    if (!m) return null
    if (!pattern) {
      pattern = { prefix: m[1], suffix: m[3], numbers: [] }
    } else if (pattern.prefix !== m[1] || pattern.suffix !== m[3]) {
      return null
    }
    pattern.numbers.push(parseInt(m[2], 10))
  }
  return pattern
}

/**
 * 核心序列生成：给定一组原始单元格，生成后续 count 个值。
 * 支持：数字等差、日期（序列号）等差、文本编号（Item 1）、公式相对平移、普通循环复制。
 */
export function extrapolate(source: (Cell | null)[], count: number, dr: number, dc: number): (Cell | null)[] {
  if (count <= 0 || source.length === 0) return []
  const out: (Cell | null)[] = []

  const plain = source.map((cell) => cell && cell.f === undefined ? cell : null)
  const allNumbers = plain.every(
    (cell): cell is Cell => !!cell && typeof cell.v === 'number',
  )
  if (allNumbers) {
    const series = numericSeries(plain.map((c) => c!.v as number), count)
    if (series) {
      for (let i = 0; i < count; i++) {
        const template = source[source.length - 1] ?? source[source.length - 1]
        out.push({ v: series[i], s: template?.s })
      }
      return out
    }
  }

  const allStrings = plain.every((cell): cell is Cell => !!cell && typeof cell.v === 'string')
  if (allStrings) {
    const pattern = textPattern(plain.map((c) => c!.v as string))
    if (pattern) {
      const series = numericSeries(pattern.numbers, count)
      if (series) {
        const digits = pattern.numbers[pattern.numbers.length - 1].toString().length
        for (let i = 0; i < count; i++) {
          const n = Math.round(series[i])
          const template = source[source.length - 1]
          out.push({ v: pattern.prefix + String(n).padStart(digits, '0') + pattern.suffix, s: template?.s })
        }
        return out
      }
    }
  }

  // 含公式：按周期复制并平移相对引用
  for (let i = 0; i < count; i++) {
    const cycleIndex = i % source.length
    const sourceIndex = cycleIndex
    const template = source[sourceIndex]
    if (!template) {
      out.push(null)
      continue
    }
    if (template.f !== undefined) {
      const steps = Math.floor(i / source.length) + 1
      out.push({
        f: translateFormula(template.f, dr * steps, dc * steps),
        s: template.s,
      })
    } else {
      out.push({ v: template.v, f: undefined, s: template.s })
    }
  }
  return out
}

/** 根据源区域和拖拽目标区域计算填充结果（只返回扩展部分） */
export function computeFill(
  sourceRange: Range,
  targetRange: Range,
  getCell: (r: number, c: number) => Cell | null,
): FillDraft[] {
  const drafts: FillDraft[] = []
  const vertical = targetRange.r2 > sourceRange.r2 || targetRange.r1 < sourceRange.r1
  if (vertical) {
    const down = targetRange.r2 > sourceRange.r2
    const count = down ? targetRange.r2 - sourceRange.r2 : sourceRange.r1 - targetRange.r1
    if (count <= 0) return drafts
    for (let c = sourceRange.c1; c <= sourceRange.c2; c++) {
      const values: (Cell | null)[] = []
      for (let r = sourceRange.r1; r <= sourceRange.r2; r++) values.push(getCell(r, c))
      // 向上填充：反转后按“向后延续”的同一套逻辑处理
      const ordered = down ? values : values.slice().reverse()
      const generated = extrapolate(ordered, count, down ? 1 : -1, 0)
      for (let i = 0; i < count; i++) {
        const r = down ? sourceRange.r2 + 1 + i : sourceRange.r1 - 1 - i
        drafts.push({ r, c, cell: generated[i] })
      }
    }
    return drafts
  }
  const right = targetRange.c2 > sourceRange.c2
  const count = right ? targetRange.c2 - sourceRange.c2 : sourceRange.c1 - targetRange.c1
  if (count <= 0) return drafts
  for (let r = sourceRange.r1; r <= sourceRange.r2; r++) {
    const values: (Cell | null)[] = []
    for (let c = sourceRange.c1; c <= sourceRange.c2; c++) values.push(getCell(r, c))
    const ordered = right ? values : values.slice().reverse()
    const generated = extrapolate(ordered, count, 0, right ? 1 : -1)
    for (let i = 0; i < count; i++) {
      const c = right ? sourceRange.c2 + 1 + i : sourceRange.c1 - 1 - i
      drafts.push({ r, c, cell: generated[i] })
    }
  }
  return drafts
}
