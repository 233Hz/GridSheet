import { describe, expect, it } from 'vitest'
import { analyzeDuplicates } from './duplicates'
import type { DupInputCell, DupOptions } from './duplicates'

const base: DupOptions = {
  mode: 'duplicate',
  scope: 'column',
  caseSensitive: false,
  trim: true,
}

function col(texts: string[], c = 0): DupInputCell[] {
  return texts.map((text, r) => ({ r, c, text }))
}

describe('analyzeDuplicates', () => {
  it('按列找出重复值并按次数排序', () => {
    const result = analyzeDuplicates(col(['A', 'B', 'A', 'C', 'A', 'B']), base)
    expect(result.compared).toBe(6)
    expect(result.groupCount).toBe(2)
    expect(result.markedCount).toBe(5)
    expect(result.groups.map((group) => [group.text, group.count])).toEqual([
      ['A', 3],
      ['B', 2],
    ])
    expect(result.groups[0].cells).toEqual([
      { r: 0, c: 0 },
      { r: 2, c: 0 },
      { r: 4, c: 0 },
    ])
    expect(result.marked).toHaveLength(5)
    expect(result.truncated).toBe(false)
  })

  it('默认忽略大小写与值前后的空白', () => {
    const result = analyzeDuplicates(col([' abc', 'ABC ', 'abc']), base)
    expect(result.groupCount).toBe(1)
    expect(result.groups[0].count).toBe(3)
    // 展示文本保留第一次出现的原始写法
    expect(result.groups[0].text).toBe('abc')
  })

  it('区分大小写时不再合并', () => {
    const result = analyzeDuplicates(col(['abc', 'ABC']), { ...base, caseSensitive: true })
    expect(result.groupCount).toBe(0)
    expect(result.markedCount).toBe(0)
  })

  it('不忽略空白时，带空格的写法算作不同值', () => {
    const result = analyzeDuplicates(col(['abc', ' abc', 'abc']), { ...base, trim: false })
    expect(result.groupCount).toBe(1)
    expect(result.groups[0].count).toBe(2)
  })

  it('唯一值模式只返回出现一次的值', () => {
    const result = analyzeDuplicates(col(['A', 'B', 'A', 'C']), { ...base, mode: 'unique' })
    expect(result.groupCount).toBe(2)
    expect(result.markedCount).toBe(2)
    expect(result.groups.map((group) => group.text)).toEqual(['B', 'C'])
    expect(result.groups.every((group) => group.count === 1)).toBe(true)
  })

  it('按列独立比较时不同列的同值不算重复', () => {
    const cells: DupInputCell[] = [
      { r: 0, c: 0, text: 'X' },
      { r: 0, c: 1, text: 'X' },
    ]
    expect(analyzeDuplicates(cells, base).groupCount).toBe(0)
    expect(analyzeDuplicates(cells, { ...base, scope: 'all' }).groupCount).toBe(1)
  })

  it('跨列整体比较会合并不同列的同值并记录各自位置', () => {
    const cells: DupInputCell[] = [
      { r: 0, c: 0, text: 'X' },
      { r: 1, c: 1, text: 'X' },
    ]
    const result = analyzeDuplicates(cells, { ...base, scope: 'all' })
    expect(result.groups[0].col).toBe(-1)
    expect(result.groups[0].cells).toEqual([
      { r: 0, c: 0 },
      { r: 1, c: 1 },
    ])
  })

  it('空值与纯空白不参与比较', () => {
    const result = analyzeDuplicates(col(['', '   ', 'A', 'A']), base)
    expect(result.compared).toBe(2)
    expect(result.groups[0].count).toBe(2)
  })

  it('组数超过上限时截断展示但统计仍然准确', () => {
    const texts: string[] = []
    for (let i = 0; i < 10; i++) texts.push(`v${i}`, `v${i}`)
    const result = analyzeDuplicates(col(texts), { ...base, maxGroups: 3 })
    expect(result.groupCount).toBe(10)
    expect(result.groups).toHaveLength(3)
    expect(result.markedCount).toBe(20)
    expect(result.truncated).toBe(true)
  })

  it('单组位置过多时只保留上限内的位置', () => {
    const result = analyzeDuplicates(col(['A', 'A', 'A', 'A']), { ...base, maxCellsPerGroup: 2 })
    expect(result.groups[0].count).toBe(4)
    expect(result.groups[0].cells).toHaveLength(2)
    expect(result.groups[0].truncated).toBe(true)
    expect(result.markedCount).toBe(4)
    expect(result.truncated).toBe(true)
  })

  it('没有重复值时返回空结果', () => {
    const result = analyzeDuplicates(col(['A', 'B', 'C']), base)
    expect(result.compared).toBe(3)
    expect(result.groupCount).toBe(0)
    expect(result.groups).toEqual([])
    expect(result.marked).toEqual([])
    expect(result.truncated).toBe(false)
  })
})
