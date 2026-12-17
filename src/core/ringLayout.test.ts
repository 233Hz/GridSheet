import { describe, expect, it } from 'vitest'
import { buildRingLayout, ringColor, squareSizeForCount } from './ringLayout'

function grid(size: number): number[][] {
  const out = Array.from({ length: size }, () => Array<number>(size).fill(0))
  for (const p of buildRingLayout(size)) out[p.r][p.c] = p.order + 1
  return out
}

describe('ringLayout', () => {
  it('按参考图生成 6×6 环形方阵', () => {
    expect(grid(6)).toEqual([
      [34, 35, 36, 17, 18, 19],
      [33, 15, 16, 5, 6, 20],
      [32, 14, 1, 2, 7, 21],
      [31, 13, 4, 3, 8, 22],
      [30, 12, 11, 10, 9, 23],
      [29, 28, 27, 26, 25, 24],
    ])
  })

  it('6×6 的圈层与外、中、内圈颜色对应', () => {
    const layout = buildRingLayout(6)
    const colorOf = (r: number, c: number) => {
      const cell = layout.find((p) => p.r === r && p.c === c)!
      return ringColor(cell.ring)
    }
    expect(new Set(layout.map((p) => p.ring))).toEqual(new Set([0, 1, 2]))
    expect(colorOf(0, 0)).toBe('#f4b183')
    expect(colorOf(1, 1)).toBe('#ffd966')
    expect(colorOf(2, 2)).toBe('#9dc3e6')
    const counts = [0, 1, 2].map((ring) => layout.filter((p) => p.ring === ring).length)
    expect(counts).toEqual([20, 12, 4])
  })

  it('支持奇数边长与 2×2', () => {
    expect(grid(2)).toEqual([
      [1, 2],
      [4, 3],
    ])
    const g3 = grid(3)
    expect(g3.flat().sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(g3[1][1]).toBe(1)
    expect(buildRingLayout(5)).toHaveLength(25)
  })

  it('源数量必须是 ≥ 2 的完全平方数', () => {
    expect(squareSizeForCount(36)).toBe(6)
    expect(squareSizeForCount(4)).toBe(2)
    expect(squareSizeForCount(1)).toBeNull()
    expect(squareSizeForCount(35)).toBeNull()
    expect(squareSizeForCount(6)).toBeNull()
  })
})
