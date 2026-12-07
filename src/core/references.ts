import type { Range } from './types'
import { parseCellLabel } from './types'

/**
 * 从公式中提取当前表内的引用区域，用于编辑时高亮。
 * - 支持 A1、$A$1、A1:B5
 * - 跳过字符串字面量、函数名与跨表引用（带 ! 的引用不在此处理）
 */
export function parseFormulaRefs(formula: string): Range[] {
  if (!formula) return []
  const body = formula.startsWith('=') ? formula.slice(1) : formula
  const results: Range[] = []
  const seen = new Set<string>()
  const segments = body.split(/("(?:[^"]|"")*")/g)

  for (let i = 0; i < segments.length; i++) {
    if (i % 2 === 1) continue
    const re =
      /(?<![A-Za-z0-9_$!])(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})(?::(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7}))?(?![A-Za-z0-9_(])/g
    let match: RegExpExecArray | null
    while ((match = re.exec(segments[i]))) {
      const start = parseCellLabel(`${match[2]}${match[4]}`)
      if (!start) continue
      const end = match[6] && match[8] ? parseCellLabel(`${match[6]}${match[8]}`) : start
      if (!end) continue
      const range: Range = {
        r1: Math.min(start.r, end.r),
        c1: Math.min(start.c, end.c),
        r2: Math.max(start.r, end.r),
        c2: Math.max(start.c, end.c),
      }
      const key = `${range.r1}:${range.c1}:${range.r2}:${range.c2}`
      if (seen.has(key)) continue
      seen.add(key)
      results.push(range)
    }
  }
  return results
}
