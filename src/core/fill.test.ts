import { describe, expect, it } from 'vitest'
import { computeFill, extrapolate, translateFormula } from './fill'
import { key, MAX_COLS } from './types'
import type { Cell } from './types'

const cell = (value: string | number | boolean): Cell => ({ v: value })

describe('translateFormula', () => {
  it('平移相对引用，保留绝对引用', () => {
    expect(translateFormula('A1+B$2+$C3+$D$4', 1, 0)).toBe('A2+B$2+$C4+$D$4')
    expect(translateFormula('SUM(A1:A3)', 0, 1)).toBe('SUM(B1:B3)')
  })

  it('跳过字符串与函数名', () => {
    expect(translateFormula('"A1"&A1', 1, 0)).toBe('"A1"&A2')
    expect(translateFormula('LOG10(A1)', 1, 0)).toBe('LOG10(A2)')
  })

  it('越界返回 #REF!', () => {
    expect(translateFormula('A1', -1, 0)).toBe('#REF!')
  })
})

describe('extrapolate', () => {
  it('数字等差', () => {
    const result = extrapolate([cell(2), cell(4)], 3, 1, 0)
    expect(result.map((c) => c?.v)).toEqual([6, 8, 10])
  })

  it('日期序列（序列号）', () => {
    const result = extrapolate([cell(45292), cell(45293)], 2, 1, 0)
    expect(result.map((c) => c?.v)).toEqual([45294, 45295])
  })

  it('文本编号', () => {
    const result = extrapolate([cell('Item 1'), cell('Item 2')], 2, 1, 0)
    expect(result.map((c) => c?.v)).toEqual(['Item 3', 'Item 4'])
  })

  it('公式相对平移', () => {
    const result = extrapolate([{ f: 'A1*2' }], 2, 1, 0)
    expect(result[0]?.f).toBe('A2*2')
    expect(result[1]?.f).toBe('A3*2')
  })
})

describe('computeFill', () => {
  const grid = new Map<number, Cell>([
    [key(0, 0), cell(1)],
    [key(1, 0), cell(3)],
  ])
  const get = (r: number, c: number): Cell | null => grid.get(key(r, c)) ?? null

  it('向下填充', () => {
    const drafts = computeFill({ r1: 0, c1: 0, r2: 1, c2: 0 }, { r1: 2, c1: 0, r2: 3, c2: 0 }, get)
    expect(drafts).toEqual([
      { r: 2, c: 0, cell: { v: 5 } },
      { r: 3, c: 0, cell: { v: 7 } },
    ])
  })

  it('向上填充', () => {
    const drafts = computeFill({ r1: 2, c1: 0, r2: 3, c2: 0 }, { r1: 0, c1: 0, r2: 1, c2: 0 }, (r, c) =>
      r >= 2 ? cell(r === 2 ? 10 : 12) : null,
    )
    expect(drafts.map((d) => d.cell?.v)).toEqual([8, 6])
  })

  it('向右填充', () => {
    const drafts = computeFill({ r1: 0, c1: 0, r2: 0, c2: 1 }, { r1: 0, c1: 2, r2: 0, c2: 3 }, (r, c) =>
      c === 0 ? cell('A') : c === 1 ? cell('B') : null,
    )
    expect(drafts.map((d) => d.cell?.v)).toEqual(['A', 'B'])
  })
})

describe('常量', () => {
  it('列上限用于 key 计算', () => {
    expect(key(3, 4) % MAX_COLS).toBe(4)
  })
})
