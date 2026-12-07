import { describe, expect, it } from 'vitest'
import {
  cellInput,
  dateToSerial,
  formatGeneral,
  formatNumber,
  parseDateText,
  parseInput,
  serialToDate,
} from './format'
import { cellLabel, parseCellLabel } from './types'

describe('parseInput', () => {
  it('解析公式与空值', () => {
    expect(parseInput('=SUM(A1:A3)')).toEqual({ cell: { f: 'SUM(A1:A3)' } })
    expect(parseInput('')).toEqual({ cell: null })
  })

  it('解析数字、千分位、百分比与货币', () => {
    expect(parseInput('42')).toEqual({ cell: { v: 42 } })
    expect(parseInput('1,234.5')).toEqual({ cell: { v: 1234.5 } })
    expect(parseInput('12.5%')).toEqual({ cell: { v: 0.125 }, style: { numFmt: 'percent' } })
    expect(parseInput('¥1,200')).toEqual({ cell: { v: 1200 }, style: { numFmt: 'currency' } })
    expect(parseInput('0x1f')).toEqual({ cell: { v: 31 } })
  })

  it('解析日期与时间', () => {
    const parsed = parseInput('2026-02-14')
    expect(parsed.style?.numFmt).toBe('date')
    expect(typeof parsed.cell?.v).toBe('number')
    expect(parseInput('2026/2/14 13:30').style?.numFmt).toBe('datetime')
    expect(parseInput('09:15').style?.numFmt).toBe('time')
  })

  it('保留文本与布尔值', () => {
    expect(parseInput('你好')).toEqual({ cell: { v: '你好' } })
    expect(parseInput('TRUE')).toEqual({ cell: { v: true } })
  })
})

describe('日期序列号', () => {
  it('与 Excel 序列号一致', () => {
    expect(dateToSerial(new Date(2024, 0, 1))).toBe(45292)
    const date = serialToDate(45292)
    expect([date.getFullYear(), date.getMonth() + 1, date.getDate()]).toEqual([2024, 1, 1])
    expect(parseDateText('2024-01-01')?.serial).toBe(45292)
  })
})

describe('数字格式化', () => {
  it('常规格式', () => {
    expect(formatGeneral(1234.5678)).toBe('1234.5678')
    expect(formatGeneral(1 / 3)).toBe('0.3333333333')
    expect(formatGeneral(0.1 + 0.2)).toBe('0.3')
  })

  it('预设格式', () => {
    expect(formatNumber(1234.5, 'number')).toBe('1,234.50')
    expect(formatNumber(0.256, 'percent')).toBe('25.60%')
    expect(formatNumber(45292, 'date')).toBe('2024/1/1')
  })
})

describe('单元格地址', () => {
  it('A1 / AA10 解析与生成', () => {
    expect(parseCellLabel('A1')).toEqual({ r: 0, c: 0 })
    expect(parseCellLabel('F10')).toEqual({ r: 9, c: 5 })
    expect(parseCellLabel('AA10')).toEqual({ r: 9, c: 26 })
    expect(cellLabel(9, 5)).toBe('F10')
    expect(cellLabel(9, 26)).toBe('AA10')
  })

  it('无效地址返回 null', () => {
    expect(parseCellLabel('1A')).toBeNull()
    expect(parseCellLabel('')).toBeNull()
  })
})

describe('cellInput', () => {
  it('公式带等号，字面值转字符串', () => {
    expect(cellInput({ f: 'A1+1' })).toBe('=A1+1')
    expect(cellInput({ v: 12 })).toBe('12')
    expect(cellInput(undefined)).toBe('')
  })
})
