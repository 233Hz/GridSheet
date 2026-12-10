import { describe, expect, it } from 'vitest'
import { Workbook } from './workbook'
import { EditorModel } from './model'
import {
  decodeDoc,
  decodeDocAsync,
  encodeDoc,
  encodeDocAsync,
  encodeWorkbookAsync,
  serializeWorkbook,
  workbookFromDoc,
} from './serialize'

describe('序列化 / 反序列化', () => {
  it('保留单元格、样式、合并、冻结与尺寸', () => {
    const workbook = new Workbook(false)
    const sheet = workbook.addSheet('数据')
    const style = workbook.styles.intern({ bold: true, bg: '#ffeeaa', numFmt: 'percent' })
    sheet.setRaw(0, 0, { v: '标题', s: style })
    sheet.setRaw(1, 1, { v: 0.25, s: style })
    sheet.setRaw(2, 1, { f: 'B2*2' })
    sheet.addMerge({ r1: 0, c1: 0, r2: 0, c2: 2 })
    sheet.freezeRows = 1
    sheet.freezeCols = 1
    sheet.colAxis.setSize(1, 180)
    sheet.rowAxis.setSize(0, 44)
    sheet.setManualRowHidden(2, true)
    sheet.setManualColHidden(0, true)
    const model = new EditorModel(workbook)

    const doc = serializeWorkbook(workbook, sheet.id)
    expect(doc.sheets[0].cells).toHaveLength(3)

    const restoredWorkbook = workbookFromDoc(doc)
    const restored = restoredWorkbook.sheets[0]
    expect(restored.name).toBe('数据')
    expect(restored.get(0, 0)?.v).toBe('标题')
    expect(restored.get(2, 1)?.f).toBe('B2*2')
    expect(restored.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 2 }])
    expect(restored.freezeRows).toBe(1)
    expect(restored.freezeCols).toBe(1)
    expect(restored.colAxis.size(1)).toBe(180)
    expect(restored.rowAxis.size(0)).toBe(44)
    expect(restored.rowAxis.isHidden(2)).toBe(true)
    expect(restored.colAxis.isHidden(0)).toBe(true)
    expect(restored.manualHiddenRows.has(2)).toBe(true)
    expect(restored.manualHiddenCols.has(0)).toBe(true)
    const restoredStyle = restoredWorkbook.styles.get(restored.get(0, 0)?.s)
    expect(restoredStyle.bold).toBe(true)
    expect(restoredStyle.numFmt).toBe('percent')

    const restoredModel = new EditorModel(restoredWorkbook)
    restoredModel.syncAllFormulas()
    expect(restoredModel.displayText(restored, 1, 1)).toBe('25.00%')
    expect(restoredModel.displayText(restored, 2, 1)).toBe('0.5')
  })

  it('gzip 编码可还原', () => {
    const workbook = new Workbook(true)
    workbook.sheets[0].setRaw(0, 0, { v: 'hello' })
    const doc = serializeWorkbook(workbook, workbook.sheets[0].id)
    const bytes = encodeDoc(doc)
    expect(bytes.length).toBeGreaterThan(0)
    const decoded = decodeDoc(bytes)
    expect(decoded.sheets[0].cells[0][2]).toBe('hello')
  })

  it('异步 gzip 编码可还原', async () => {
    const workbook = new Workbook(true)
    workbook.sheets[0].setRaw(0, 0, { v: 'hello' })
    const doc = serializeWorkbook(workbook, workbook.sheets[0].id)
    const bytes = await encodeDocAsync(doc)
    expect(bytes.length).toBeGreaterThan(0)
    // 与同步 fflate 实现互通，兼容不支持 CompressionStream 的浏览器
    expect(decodeDoc(bytes).sheets[0].cells[0][2]).toBe('hello')
    const decoded = await decodeDocAsync(bytes)
    expect(decoded.sheets[0].cells[0][2]).toBe('hello')
  })

  it('分块异步编码与一次编码结果一致', async () => {
    const workbook = new Workbook(false)
    const sheet = workbook.addSheet('数据')
    const style = workbook.styles.intern({ bold: true, numFmt: 'date' })
    sheet.setRaw(0, 0, { v: '标题' })
    for (let r = 1; r <= 250; r++) {
      sheet.setRaw(r, 0, { v: r, s: style })
      sheet.setRaw(r, 1, { v: `行${r}` })
    }
    sheet.addMerge({ r1: 0, c1: 0, r2: 0, c2: 1 })
    sheet.colAxis.setSize(0, 160)
    sheet.rowAxis.setSize(0, 40)
    workbook.links.push({
      id: 'k-chunk',
      a: { sheetId: sheet.id, col: 0, r1: 1, r2: 250 },
      b: { sheetId: sheet.id, col: 1, r1: 1, r2: 250 },
    })
    const expected = serializeWorkbook(workbook, sheet.id)
    const bytes = await encodeWorkbookAsync(workbook, sheet.id, {
      chunkSize: 1000,
      yieldToMain: async () => {},
    })
    expect(bytes.length).toBeGreaterThan(0)
    const decoded = decodeDoc(bytes)
    expect(decoded.sheets).toEqual(expected.sheets)
    expect(decoded.styles).toEqual(expected.styles)
    expect(decoded.links).toEqual(expected.links)
    expect(decoded.activeSheetIndex).toBe(expected.activeSheetIndex)
  })

  it('可只还原指定工作表', () => {
    const workbook = new Workbook(false)
    const a = workbook.addSheet('A表')
    a.setRaw(0, 0, { v: 'a' })
    const b = workbook.addSheet('B表')
    b.setRaw(0, 0, { v: 'b' })
    const doc = serializeWorkbook(workbook, a.id)
    const restored = workbookFromDoc(doc, new Set(['B表']))
    expect(restored.sheets.map((sheet) => sheet.name)).toEqual(['B表'])
    expect(restored.sheets[0].get(0, 0)?.v).toBe('b')
  })

  it('保留工作表关联并在加载后重新映射', () => {
    const workbook = new Workbook(false)
    const orders = workbook.addSheet('订单')
    const customers = workbook.addSheet('客户')
    orders.setRaw(0, 0, { v: 'A001' })
    customers.setRaw(0, 0, { v: 'A001' })
    workbook.links.push({
      id: 'k-test',
      a: { sheetId: orders.id, col: 0, r1: 0, r2: 0 },
      b: { sheetId: customers.id, col: 0, r1: 0, r2: 0 },
    })

    const doc = serializeWorkbook(workbook, orders.id)
    expect(doc.links).toEqual([
      {
        a: { sheet: '订单', col: 0, r1: 0, r2: 0 },
        b: { sheet: '客户', col: 0, r1: 0, r2: 0 },
      },
    ])

    const restored = workbookFromDoc(doc)
    expect(restored.links).toHaveLength(1)
    const model = new EditorModel(restored)
    const hit = model.lookupLinks(restored.sheets[0].id, 0, 0)
    expect(hit[0]?.targetSheetId).toBe(restored.sheets[1].id)
  })
})
