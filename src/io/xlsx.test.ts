import { describe, expect, it } from 'vitest'
import { strToU8, unzipSync, zipSync } from 'fflate'
import * as XLSX from 'xlsx'
import { Workbook } from '../core/workbook'
import { EditorModel } from '../core/model'
import { key, parseA1Ref } from '../core/types'
import { exportXlsx, importXlsx, parseXlsx, parseXlsxColumnar } from './xlsx'
import { readXlsxExtras } from './xlsxStyles'
import { buildWorkbookSubset, inspectWorkbookZip } from './xlsxZip'
import {
  columnarTransferables,
  workbookFromColumnar,
  workbookFromColumnarAsync,
} from './xlsxColumnar'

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
      const pos = parseA1Ref(ref)
      if (!pos) return undefined
      const id = sheetExtra!.styleIds.get(key(pos.r, pos.c))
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

  it('列式传输格式可无损重建单元格、样式与尺寸', async () => {
    const { workbook } = buildModel()
    const model = new EditorModel(workbook)
    const bytes = exportXlsx(model)
    const columnar = parseXlsxColumnar(bytes)
    expect(columnar.sheets).toHaveLength(1)
    expect(columnar.sheets[0].cellCount).toBeGreaterThan(0)

    const rebuilt = workbookFromColumnar(columnar)
    const sheet = rebuilt.sheets[0]
    expect(sheet.get(1, 0)?.v).toBe('日期')
    expect(sheet.get(2, 2)?.f).toBe('B3*10')
    expect(typeof sheet.get(2, 2)?.v).toBe('number')
    expect(sheet.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 3 }])
    expect(sheet.freezeRows).toBe(2)
    expect(sheet.colAxis.size(0)).toBe(160)
    expect(sheet.rowAxis.size(0)).toBe(44)
    const headerStyle = rebuilt.styles.get(sheet.get(1, 0)?.s)
    expect(headerStyle.bold).toBe(true)
    expect((headerStyle.bg ?? '').toUpperCase()).toBe('#4F46E5')
    const titleStyle = rebuilt.styles.get(sheet.get(0, 0)?.s)
    expect(titleStyle.fontSize).toBe(16)

    const asyncRebuilt = await workbookFromColumnarAsync(columnar, undefined, {
      chunkSize: 2,
      yieldToMain: async () => {},
    })
    expect(asyncRebuilt).not.toBeNull()
    const asyncSheet = asyncRebuilt!.sheets[0]
    expect(asyncSheet.cells.size).toBe(sheet.cells.size)
    expect(asyncSheet.get(2, 2)?.f).toBe('B3*10')

    const buffers = columnarTransferables(columnar)
    expect(buffers.length).toBeGreaterThan(0)
    for (const buffer of buffers) expect(buffer).toBeInstanceOf(ArrayBuffer)
  })

  it('两段式元数据只读工作表名与规模', () => {
    const workbook = new Workbook(false)
    const a = workbook.addSheet('汇总')
    a.setRaw(0, 0, { v: 'A' })
    const b = workbook.addSheet('明细')
    b.setRaw(4, 2, { v: 'B' })
    const bytes = exportXlsx(new EditorModel(workbook))

    const inspected = inspectWorkbookZip(bytes)
    expect(inspected?.map((sheet) => sheet.name)).toEqual(['汇总', '明细'])
    expect(inspected?.[0]).toMatchObject({ rows: 1, cols: 1 })
    expect(inspected?.[1]).toMatchObject({ rows: 5, cols: 3 })

    const subset = buildWorkbookSubset(bytes, new Set(['明细']))
    expect(subset).not.toBeNull()
    const parts = unzipSync(subset!)
    expect(Object.keys(parts)).toContain('xl/worksheets/sheet2.xml')
    expect(Object.keys(parts)).not.toContain('xl/worksheets/sheet1.xml')
  })

  it('按工作表名只扫描选中的样式与尺寸', () => {
    const workbook = new Workbook(false)
    const a = workbook.addSheet('A')
    a.setRaw(0, 0, { v: 1, s: workbook.styles.intern({ bold: true }) })
    a.setRaw(1, 0, { v: 2 })
    a.colAxis.setSize(0, 180)
    const b = workbook.addSheet('B')
    b.setRaw(0, 0, { v: 3, s: workbook.styles.intern({ bg: '#ffeeaa' }) })
    b.colAxis.setSize(1, 220)
    const bytes = exportXlsx(new EditorModel(workbook))

    const extras = readXlsxExtras(bytes, { names: ['B'] })
    expect(extras.has('B')).toBe(true)
    expect(extras.has('A')).toBe(false)
    expect(extras.has('__index__0')).toBe(false)
    expect(extras.get('B')?.colWidths).toHaveLength(1)
    expect(extras.get('B')?.colWidths[0][0]).toBe(1)
    expect(Math.round(extras.get('B')?.colWidths[0][1] ?? 0)).toBe(220)

    const columnar = parseXlsxColumnar(bytes, ['B'])
    expect(columnar.sheets.map((sheet) => sheet.name)).toEqual(['B'])
    const rebuilt = workbookFromColumnar(columnar)
    expect(rebuilt.sheets.map((sheet) => sheet.name)).toEqual(['B'])
    expect(rebuilt.sheets[0].get(0, 0)?.v).toBe(3)
    expect(rebuilt.sheets[0].colAxis.size(1)).toBe(220)
  })

  it('导入时保留隐藏行和隐藏列', () => {
    const source = XLSX.utils.book_new()
    const ws = XLSX.utils.aoa_to_sheet([
      ['A', 'B'],
      [1, 2],
      [3, 4],
    ])
    ws['!rows'] = [{ hidden: true }]
    ws['!cols'] = [{ hidden: true }, { width: 20 }]
    XLSX.utils.book_append_sheet(source, ws, '隐藏表')
    const bytes = XLSX.write(source, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer

    const imported = importXlsx(bytes)
    const sheet = imported.sheets[0]
    expect(sheet.rowAxis.isHidden(0)).toBe(true)
    expect(sheet.colAxis.isHidden(0)).toBe(true)
    expect(sheet.manualHiddenRows.has(0)).toBe(true)
    expect(sheet.manualHiddenCols.has(0)).toBe(true)
    expect(sheet.get(2, 1)?.v).toBe(4)

    const columnar = parseXlsxColumnar(bytes)
    expect(columnar.sheets[0].hiddenRows).toContain(0)
    expect(columnar.sheets[0].hiddenCols).toContain(0)
    const rebuilt = workbookFromColumnar(columnar)
    expect(rebuilt.sheets[0].rowAxis.isHidden(0)).toBe(true)
    expect(rebuilt.sheets[0].colAxis.isHidden(0)).toBe(true)

    const exported = exportXlsx(new EditorModel(imported))
    const again = importXlsx(exported)
    expect(again.sheets[0].rowAxis.isHidden(0)).toBe(true)
    expect(again.sheets[0].colAxis.isHidden(0)).toBe(true)
  })

  it('解析边框线型与 indexed / theme 颜色', () => {
    const xml = (text: string) => strToU8(text)
    const bytes = zipSync({
      '[Content_Types].xml': xml(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      ),
      '_rels/.rels': xml(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ),
      'xl/workbook.xml': xml(
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="边框" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': xml(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/styles.xml': xml(`<?xml version="1.0"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<borders count="3">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="hair"><color indexed="64"/></left><right style="mediumDashed"><color indexed="22"/></right><top style="dashDot"><color rgb="FF336699"/></top><bottom style="double"><color theme="1"/></bottom><diagonal/></border>
<border><left style="medium"><color indexed="22"/></left><right style="dotted"><color indexed="8"/></right><top style="thick"><color rgb="FF123456"/></top><bottom style="dashed"><color theme="4" tint="0.5"/></bottom><diagonal/></border>
</borders>
<cellXfs count="3">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="2" xfId="0"/>
</cellXfs>
</styleSheet>`),
      'xl/worksheets/sheet1.xml': xml(
        '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="1"><v>1</v></c><c r="B1" s="2"><v>2</v></c></row></sheetData></worksheet>',
      ),
    })

    const extra = readXlsxExtras(bytes).get('边框')
    expect(extra).toBeTruthy()
    const bordersAt = (r: number, c: number) => {
      const id = extra!.styleIds.get(key(r, c))
      return id === undefined ? undefined : extra!.palette[id].borders
    }
    expect(bordersAt(0, 0)).toEqual({
      left: { style: 'hair', color: '#000000' },
      right: { style: 'mediumDashed', color: '#C0C0C0' },
      top: { style: 'dashDot', color: '#336699' },
      bottom: { style: 'double', color: '#000000' },
    })
    expect(bordersAt(0, 1)).toEqual({
      left: { style: 'medium', color: '#C0C0C0' },
      right: { style: 'dotted', color: '#000000' },
      top: { style: 'thick', color: '#123456' },
      bottom: { style: 'dashed', color: '#A2B9E2' },
    })
  })

  it('扩展边框线型导出再导入保持', () => {
    const workbook = new Workbook(false)
    const sheet = workbook.addSheet('边框')
    const style = workbook.styles.intern({
      borders: {
        top: { style: 'hair', color: '#000000' },
        right: { style: 'mediumDashed', color: '#C0C0C0' },
        bottom: { style: 'dashDot', color: '#336699' },
        left: { style: 'double', color: '#123456' },
      },
    })
    sheet.setRaw(0, 0, { v: 1, s: style })
    const imported = importXlsx(exportXlsx(new EditorModel(workbook)))
    const borders = imported.styles.get(imported.sheets[0].get(0, 0)?.s).borders
    expect(borders).toEqual({
      top: { style: 'hair', color: '#000000' },
      right: { style: 'mediumDashed', color: '#C0C0C0' },
      bottom: { style: 'dashDot', color: '#336699' },
      left: { style: 'double', color: '#123456' },
    })
  })
})
