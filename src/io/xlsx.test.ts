import { describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import { Workbook } from '../core/workbook'
import { EditorModel } from '../core/model'
import { exportXlsx, importXlsx, parseXlsx } from './xlsx'
import { readXlsxExtras } from './xlsxStyles'

describe('xlsx 导出 / 导入', () => {
  function buildModel() {
    const workbook = new Workbook(false)
    const sheet = workbook.addSheet('报表')
    const header = workbook.styles.intern({
      bold: true,
      color: '#ffffff',
      bg: '#4f46e5',
      hAlign: 'center',
      vAlign: 'middle',
    })
    const dateStyle = workbook.styles.intern({ numFmt: 'date' })
    const moneyStyle = workbook.styles.intern({ numFmt: 'currency' })
    sheet.setRaw(0, 0, { v: '销售概览', s: workbook.styles.intern({ bold: true, fontSize: 16 }) })
    sheet.addMerge({ r1: 0, c1: 0, r2: 0, c2: 3 })
    sheet.setRaw(1, 0, { v: '日期', s: header })
    sheet.setRaw(1, 1, { v: '数量', s: header })
    sheet.setRaw(1, 2, { v: '金额', s: header })
    sheet.setRaw(2, 0, { v: 45292, s: dateStyle })
    sheet.setRaw(2, 1, { v: 2 })
    sheet.setRaw(2, 2, { f: 'B3*10', s: moneyStyle })
    sheet.freezeRows = 2
    sheet.freezeCols = 0
    sheet.colAxis.setSize(0, 160)
    sheet.rowAxis.setSize(0, 44)
    const model = new EditorModel(workbook)
    return { workbook, sheet, model }
  }

  it('导出包含公式、样式、合并、宽度与冻结', () => {
    const { model } = buildModel()
    const bytes = exportXlsx(model)
    const parts = unzipSync(bytes)
    expect(Object.keys(parts)).toContain('xl/workbook.xml')
    expect(Object.keys(parts)).toContain('xl/styles.xml')
    expect(Object.keys(parts)).toContain('xl/worksheets/sheet1.xml')

    const extras = readXlsxExtras(bytes)
    const sheetExtra = extras.get('报表')
    expect(sheetExtra).toBeTruthy()
    expect(sheetExtra!.freezeRows).toBe(2)
    const styleAt = (ref: string) => {
      const id = sheetExtra!.styleIds.get(ref)
      return id === undefined ? undefined : sheetExtra!.palette[id]
    }
    const headerStyle = styleAt('A2')
    expect(headerStyle?.bold).toBe(true)
    expect(headerStyle?.bg?.toUpperCase()).toBe('#4F46E5')
    expect(headerStyle?.hAlign).toBe('center')
    const dateStyle = styleAt('A3')
    expect(dateStyle?.numFmt).toBe('date')
  })

  it('重新导入后数值、公式、样式与尺寸保持', () => {
    const { model } = buildModel()
    const bytes = exportXlsx(model)
    const imported = importXlsx(bytes)
    expect(imported.sheets).toHaveLength(1)
    const sheet = imported.sheets[0]
    expect(sheet.name).toBe('报表')
    expect(sheet.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 3 }])
    expect(sheet.freezeRows).toBe(2)
    expect(sheet.colAxis.size(0)).toBe(160)
    expect(sheet.rowAxis.size(0)).toBe(44)
    expect(sheet.get(1, 0)?.v).toBe('日期')
    expect(sheet.get(2, 2)?.f).toBe('B3*10')

    const importedModel = new EditorModel(imported)
    importedModel.syncAllFormulas()
    expect(importedModel.displayText(sheet, 2, 2)).toBe('¥20.00')
    expect(importedModel.displayText(sheet, 2, 0)).toBe('2024/1/1')

    const headerStyle = imported.styles.get(sheet.get(1, 0)?.s)
    expect(headerStyle.bold).toBe(true)
    expect((headerStyle.bg ?? '').toUpperCase()).toBe('#4F46E5')
    const titleStyle = imported.styles.get(sheet.get(0, 0)?.s)
    expect(titleStyle.fontSize).toBe(16)
  })

  it('可选择部分工作表导入', () => {
    const workbook = new Workbook(false)
    const summary = workbook.addSheet('汇总')
    summary.setRaw(0, 0, { v: 'A' })
    const detail = workbook.addSheet('明细')
    detail.setRaw(0, 0, { v: 'B' })
    detail.setRaw(1, 2, { v: 3 })
    const bytes = exportXlsx(new EditorModel(workbook))

    const parsed = parseXlsx(bytes)
    expect(parsed.sheets.map((sheet) => sheet.name)).toEqual(['汇总', '明细'])
    expect(parsed.sheets[0]).toMatchObject({ rows: 1, cols: 1 })
    expect(parsed.sheets[1]).toMatchObject({ rows: 2, cols: 3 })

    const imported = importXlsx(bytes, ['明细'])
    expect(imported.sheets.map((sheet) => sheet.name)).toEqual(['明细'])
    expect(imported.sheets[0].get(0, 0)?.v).toBe('B')
    expect(imported.sheets[0].get(1, 2)?.v).toBe(3)
  })
})
