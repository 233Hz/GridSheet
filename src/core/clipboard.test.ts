import { describe, expect, it } from 'vitest'
import { parseDelimited } from './clipboard'

describe('parseDelimited', () => {
  it('解析 TSV 与带引号字段', () => {
    const text = 'a\tb\tc\r\n1\t"x\ty"\t"he said ""hi"""\r\n'
    expect(parseDelimited(text)).toEqual([
      ['a', 'b', 'c'],
      ['1', 'x\ty', 'he said "hi"'],
    ])
  })

  it('解析 CSV 换行字段', () => {
    const rows = parseDelimited('"line1\nline2",b\n1,2', ',')
    expect(rows).toEqual([
      ['line1\nline2', 'b'],
      ['1', '2'],
    ])
  })

  it('忽略末尾空行', () => {
    expect(parseDelimited('a\tb\n\n')).toEqual([['a', 'b']])
  })
})
