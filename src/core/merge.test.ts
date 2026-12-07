import { describe, expect, it } from 'vitest'
import { Workbook } from './workbook'
import { EditorModel } from './model'
import { appendSheets, rewriteSheetRefs } from './merge'

describe('追加工作表', () => {
  it('复制单元格、样式、合并、冻结、尺寸与颜色', () => {
    const source = new Workbook(false)
    const sheet = source.addSheet('明细')
    sheet.setRaw(0, 0, { v: '标题', s: source.styles.intern({ bold: true, fontSize: 16 }) })
    sheet.setRaw(1, 0, { v: 1 })
    sheet.setRaw(1, 1, { v: 2 })
    sheet.setMerges([{ r1: 0, c1: 0, r2: 0, c2: 1 }])
    sheet.freezeRows = 1
    sheet.freezeCols = 0
    sheet.colAxis.setSize(0, 150)
    sheet.rowAxis.setSize(0, 30)
    sheet.color = '#111111'

    const target = new Workbook(false)
    target.addSheet('现有')
    const added = appendSheets(target, source, [sheet.id])

    expect(added).toHaveLength(1)
    const dst = added[0]
    expect(dst.name).toBe('明细')
    expect(dst.get(0, 0)?.v).toBe('标题')
    expect(target.styles.get(dst.get(0, 0)?.s).bold).toBe(true)
    expect(target.styles.get(dst.get(0, 0)?.s).fontSize).toBe(16)
    expect(dst.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 1 }])
    expect(dst.freezeRows).toBe(1)
    expect(dst.colAxis.size(0)).toBe(150)
    expect(dst.rowAxis.size(0)).toBe(30)
    expect(dst.color).toBe('#111111')
  })

  it('重名工作表自动改名并改写公式引用', () => {
    const source = new Workbook(false)
    const data = source.addSheet('数据')
    data.setRaw(0, 0, { v: 1 })
    const summary = source.addSheet('汇总')
    summary.setRaw(0, 0, { f: "'数据'!A1+数据!A1" })

    const target = new Workbook(false)
    target.addSheet('数据')
    const model = new EditorModel(target)
    const added = model.appendWorkbook(source, [data.id, summary.id])

    expect(added.map((sheet) => sheet.name)).toEqual(['数据 (2)', '汇总'])
    expect(added[1].get(0, 0)?.f).toBe("'数据 (2)'!A1+'数据 (2)'!A1")
    expect(model.displayText(added[1], 0, 0)).toBe('2')
  })

  it('改写带空格与单引号的表名', () => {
    const renames = new Map([["Bob's 表", "Bob's 表 (2)"]])
    expect(rewriteSheetRefs("'Bob''s 表'!A1", renames)).toBe("'Bob''s 表 (2)'!A1")
    expect(rewriteSheetRefs('SUM(明细!A1:B2)', new Map([['明细', '明细 (2)']]))).toBe(
      "SUM('明细 (2)'!A1:B2)",
    )
  })

  it('连续改名时避免二次重名', () => {
    const source = new Workbook(false)
    const first = source.addSheet('A')
    const second = source.addSheet('A (2)')
    const target = new Workbook(false)
    target.addSheet('A')

    const added = appendSheets(target, source, [first.id, second.id])
    expect(added.map((sheet) => sheet.name)).toEqual(['A (2)', 'A (2) (2)'])
  })
})
