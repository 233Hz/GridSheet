import { describe, expect, it } from 'vitest'
import { Axis } from './axis'

describe('Axis', () => {
  it('按默认尺寸计算偏移', () => {
    const axis = new Axis(100, 26, 18)
    expect(axis.size(0)).toBe(26)
    expect(axis.offset(0)).toBe(0)
    expect(axis.offset(10)).toBe(260)
    expect(axis.indexAt(0)).toBe(0)
    expect(axis.indexAt(259)).toBe(9)
    expect(axis.indexAt(260)).toBe(10)
  })

  it('支持稀疏覆盖并保持单调', () => {
    const axis = new Axis(100, 26, 18)
    axis.setSize(2, 60)
    axis.setSize(5, 5) // 被最小尺寸限制
    expect(axis.size(2)).toBe(60)
    expect(axis.size(5)).toBe(18)
    expect(axis.offset(3)).toBe(2 * 26 + 60)
    expect(axis.indexAt(51)).toBe(1)
    expect(axis.indexAt(52)).toBe(2)
    expect(axis.indexAt(2 * 26 + 60)).toBe(3)
  })

  it('隐藏行尺寸为 0，并跳过隐藏索引', () => {
    const axis = new Axis(10, 26, 18)
    axis.setHidden(2, true)
    axis.setHidden(5, true)
    expect(axis.size(2)).toBe(0)
    expect(axis.offset(3)).toBe(52)
    expect(axis.indexAt(52)).toBe(3)
    expect(axis.nextVisible(2)).toBe(3)
    expect(axis.prevVisible(5)).toBe(4)
    expect(axis.total()).toBe(208)
    axis.clearHidden()
    expect(axis.size(2)).toBe(26)
    expect(axis.total()).toBe(260)
  })

  it('加载 / 序列化覆盖值', () => {
    const axis = new Axis(50, 20, 10)
    axis.load([
      [1, 30],
      [5, 40],
      [80, 99], // 越界忽略
    ])
    expect(axis.size(1)).toBe(30)
    expect(axis.offset(2)).toBe(20 + 30)
    expect(axis.overridesIn()).toEqual([
      [1, 30],
      [5, 40],
    ])
  })
})
