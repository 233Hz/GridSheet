import { describe, expect, it } from 'vitest'
import { Workbook } from '../core/workbook'
import { EditorModel } from '../core/model'
import { decodeCsvBytes, exportCSV, importCSV } from './csv'

describe('CSV 导入 / 导出', () => {
  it('导出时转义逗号、引号与换行', () => {
    const workbook = new Workbook(false)
    const sheet = workbook.addSheet('Sheet1')
    sheet.setRaw(0, 0, { v: 'a,b' })
    sheet.setRaw(0, 1, { v: 'he said "hi"' })
    sheet.setRaw(0, 2, { v: 'line1\nline2' })
    sheet.setRaw(1, 0, { v: 10 })
    sheet.setRaw(1, 1, { f: 'A2*2' })
    const model = new EditorModel(workbook)
    model.syncAllFormulas()
    const csv = exportCSV(model)
    expect(csv).toContain('"a,b"')
    expect(csv).toContain('"he said ""hi"""')
    expect(csv).toContain('"line1\nline2"')
    expect(csv).toContain('20')
  })

  it('导入结构化 CSV', () => {
    const workbook = importCSV('名称,数量,备注\n"显示器, 27寸",3,"含""税"""\n',)
    const sheet = workbook.sheets[0]
    expect(sheet.get(0, 0)?.v).toBe('名称')
    expect(sheet.get(1, 0)?.v).toBe('显示器, 27寸')
    expect(sheet.get(1, 1)?.v).toBe(3)
    expect(sheet.get(1, 2)?.v).toBe('含"税"')
  })

  it('导入公式与日期', () => {
    const workbook = importCSV('=1+2,2026-01-31')
    const sheet = workbook.sheets[0]
    expect(sheet.get(0, 0)?.f).toBe('1+2')
    expect(workbook.styles.get(sheet.get(0, 1)?.s).numFmt).toBe('date')
  })

  it('按传入名称命名导入的工作表', () => {
    const workbook = importCSV('id,name\n1,alpha', '订单明细')
    expect(workbook.sheets[0].name).toBe('订单明细')
  })

  it('识别 UTF-8 BOM、UTF-16 与 GBK 编码', () => {
    const utf8 = new TextEncoder().encode('名称,数量\n中文,1')
    expect(decodeCsvBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]))).toBe('名称,数量\n中文,1')

    const utf16Bytes = [0xff, 0xfe]
    const utf16Text = '名称,数量\n中文,1'
    for (let i = 0; i < utf16Text.length; i++) {
      const code = utf16Text.charCodeAt(i)
      utf16Bytes.push(code & 0xff, code >> 8)
    }
    expect(decodeCsvBytes(new Uint8Array(utf16Bytes))).toBe(utf16Text)

    // “中文” 的 GBK 字节
    const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])
    expect(decodeCsvBytes(gbk)).toBe('中文')
  })
})
