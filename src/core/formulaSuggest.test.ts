import { describe, expect, it } from 'vitest'
import { HyperFormula } from 'hyperformula'
import {
  applyFormulaSuggestion,
  buildFormulaFunctions,
  formulaSuggestions,
  type FormulaFunction,
} from './formulaSuggest'

const functions: FormulaFunction[] = [
  { name: 'SUM', description: '求和', category: 'Math' },
  { name: 'SUMIF', description: '条件求和', category: 'Math' },
  { name: 'SUMIFS', description: '多条件求和', category: 'Math' },
  { name: 'SUMPRODUCT', description: '数组乘积求和', category: 'Math' },
  { name: 'AVERAGE', description: '平均值', category: 'Statistical' },
]

describe('公式函数提示', () => {
  it('只在公式上下文中给出前缀建议', () => {
    expect(formulaSuggestions(functions, 'sum', 3)).toBeNull()
    const result = formulaSuggestions(functions, '=su', 3)
    expect(result?.items.map((item) => item.name)).toEqual([
      'SUM',
      'SUMIF',
      'SUMIFS',
      'SUMPRODUCT',
    ])
    expect(result?.start).toBe(1)
    expect(result?.token).toBe('su')
  })

  it('支持运算符、括号与逗号后的函数输入', () => {
    expect(formulaSuggestions(functions, '=1+su', 5)?.items[0]?.name).toBe('SUM')
    expect(formulaSuggestions(functions, '=IF(A1,su', 9)?.items[0]?.name).toBe('SUM')
    expect(formulaSuggestions(functions, '=ROUND(su', 9)?.items[0]?.name).toBe('SUM')
  })

  it('字符串、工作表名与区域引用中不提示', () => {
    expect(formulaSuggestions(functions, '="sum', 5)).toBeNull()
    expect(formulaSuggestions(functions, "='su", 4)).toBeNull()
    expect(formulaSuggestions(functions, '=A1:su', 6)).toBeNull()
    expect(formulaSuggestions(functions, '=SUM!su', 7)).toBeNull()
    expect(formulaSuggestions(functions, '="Bob\'s"&su', 11)?.items[0]?.name).toBe('SUM')
  })

  it('在光标处替换函数名并补全括号', () => {
    const context = formulaSuggestions(functions, '=su', 3)!
    const simple = applyFormulaSuggestion('=su', context, 'SUM')
    expect(simple).toEqual({ value: '=SUM()', caret: 5 })

    const withCall = formulaSuggestions(functions, '=su(A1)', 3)!
    const call = applyFormulaSuggestion('=su(A1)', withCall, 'SUM')
    expect(call).toEqual({ value: '=SUM(A1)', caret: 4 })
  })

  it('限制建议数量并按前缀长度排序', () => {
    const result = formulaSuggestions(functions, '=sum', 4, 2)
    expect(result?.items.map((item) => item.name)).toEqual(['SUM', 'SUMIF'])
  })

  it('内置函数都有中文描述，并带示例、隐藏内部运算符', () => {
    const hf = HyperFormula.buildEmpty({ licenseKey: 'gpl-v3' })
    const list = buildFormulaFunctions(hf)
    expect(list.length).toBeGreaterThan(350)
    expect(list.every((item) => /[\u4e00-\u9fa5]/.test(item.description))).toBe(true)
    expect(list.some((item) => item.name.startsWith('HF.'))).toBe(false)
    const sum = list.find((item) => item.name === 'SUM')
    expect(sum?.description).toBe('求和')
    expect(sum?.example).toContain('SUM')
    expect(list.find((item) => item.name === 'VLOOKUP')?.description).toBe('按列查找')
  })
})
