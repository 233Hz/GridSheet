import { describe, expect, it } from 'vitest'
import { parseFormulaRefs } from './references'

describe('parseFormulaRefs', () => {
  it('提取单元格与区域引用', () => {
    expect(parseFormulaRefs('=SUM(A1:B2)+C3')).toEqual([
      { r1: 0, c1: 0, r2: 1, c2: 1 },
      { r1: 2, c1: 2, r2: 2, c2: 2 },
    ])
  })

  it('支持绝对引用', () => {
    expect(parseFormulaRefs('=$A$1+$B2+C$3')).toEqual([
      { r1: 0, c1: 0, r2: 0, c2: 0 },
      { r1: 1, c1: 1, r2: 1, c2: 1 },
      { r1: 2, c1: 2, r2: 2, c2: 2 },
    ])
  })

  it('跳过字符串、函数名与跨表引用', () => {
    expect(parseFormulaRefs('=LOG10(A1)&"B2"')).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 0 }])
    expect(parseFormulaRefs("=Sheet1!A1+'其他表'!B2")).toEqual([])
  })

  it('去重与反向区域规范化', () => {
    expect(parseFormulaRefs('=B2:A1+A1+B2:A1')).toEqual([
      { r1: 0, c1: 0, r2: 1, c2: 1 },
      { r1: 0, c1: 0, r2: 0, c2: 0 },
    ])
  })
})
