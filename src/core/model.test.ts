import { describe, expect, it } from 'vitest'
import { Workbook } from './workbook'
import { EditorModel } from './model'
import { MAX_ROWS, singleCellRange } from './types'

function setup() {
  const workbook = new Workbook(false)
  const sheet = workbook.addSheet('Sheet1')
  const model = new EditorModel(workbook)
  return { workbook, sheet, model }
}

describe('EditorModel 单元格与公式', () => {
  it('写入字面值、公式并计算', () => {
    const { model, sheet } = setup()
    model.setCellInput(sheet, 0, 0, '1')
    model.setCellInput(sheet, 1, 0, '2')
    model.setCellInput(sheet, 0, 1, '=A1+A2')
    expect(sheet.get(0, 1)?.f).toBe('A1+A2')
    expect(model.displayText(sheet, 0, 1)).toBe('3')
    expect(sheet.formulaCount).toBe(1)
  })

  it('支持撤销 / 重做', () => {
    const { model, sheet } = setup()
    model.setCellInput(sheet, 0, 0, 'hello')
    expect(sheet.get(0, 0)?.v).toBe('hello')
    model.undo()
    expect(sheet.get(0, 0)).toBeUndefined()
    model.redo()
    expect(sheet.get(0, 0)?.v).toBe('hello')
  })

  it('删除内容但保留格式', () => {
    const { model, sheet } = setup()
    model.setCellInput(sheet, 0, 0, '42')
    model.applyStyle(singleCellRange(0, 0), { bold: true }, 'bold')
    expect(sheet.get(0, 0)?.s).toBeGreaterThan(0)
    model.clearRange(sheet, singleCellRange(0, 0), true)
    expect(sheet.get(0, 0)?.v).toBeUndefined()
    expect(sheet.get(0, 0)?.s).toBeGreaterThan(0)
  })

  it('日期输入自动套用数字格式', () => {
    const { model, sheet, workbook } = setup()
    model.setCellInput(sheet, 0, 0, '2026-02-14')
    const style = workbook.styles.get(sheet.get(0, 0)?.s)
    expect(style.numFmt).toBe('date')
    expect(model.displayText(sheet, 0, 0)).toBe('2026/2/14')
  })
})

describe('查找', () => {
  it('只返回当前工作表的匹配', () => {
    const { workbook, sheet, model } = setup()
    model.setCellInput(sheet, 0, 0, '100')
    const sheet2 = workbook.addSheet('Sheet2')
    model.setCellInput(sheet2, 0, 0, '100')
    const first = model.findMatches('100')
    expect(first).toHaveLength(1)
    expect(first[0].sheetId).toBe(sheet.id)
    model.setActiveSheet(sheet2.id)
    const second = model.findMatches('100')
    expect(second).toHaveLength(1)
    expect(second[0].sheetId).toBe(sheet2.id)
  })
})

describe('公式同步范围', () => {
  it('只同步含公式的表和被公式引用的表', () => {
    const workbook = new Workbook(false)
    const untouched = workbook.addSheet('未使用')
    untouched.setRaw(0, 0, { v: 1 })
    const data = workbook.addSheet('数据')
    data.setRaw(0, 0, { v: 10 })
    const calc = workbook.addSheet('汇总')
    calc.setRaw(0, 0, { f: "'数据'!A1+1" })
    const model = new EditorModel(workbook)

    model.syncAllFormulas()

    expect(model.engine.isDirty(calc)).toBe(false)
    expect(model.engine.isDirty(data)).toBe(false)
    expect(model.engine.isDirty(untouched)).toBe(true)
    expect(model.displayText(calc, 0, 0)).toBe('11')
  })
})

describe('结构操作', () => {
  it('插入与删除行', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: 'a' })
    sheet.setRaw(1, 0, { v: 'b' })
    model.insertRows(1, 1)
    expect(sheet.get(2, 0)?.v).toBe('b')
    model.deleteRows(0, 1)
    expect(sheet.get(1, 0)?.v).toBe('b')
    model.undo()
    expect(sheet.get(2, 0)?.v).toBe('b')
  })

  it('插入列时同步合并区', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: 'title' })
    sheet.addMerge({ r1: 0, c1: 0, r2: 0, c2: 1 })
    model.insertCols(1, 1)
    expect(sheet.merges[0]).toEqual({ r1: 0, c1: 0, r2: 0, c2: 2 })
    model.undo()
    expect(sheet.merges[0]).toEqual({ r1: 0, c1: 0, r2: 0, c2: 1 })
  })

  it('合并单元格会清空非锚点内容', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: 'a' })
    sheet.setRaw(0, 1, { v: 'b' })
    model.mergeRange({ r1: 0, c1: 0, r2: 1, c2: 1 })
    expect(sheet.getMergeAt(1, 1)).toEqual({ r1: 0, c1: 0, r2: 1, c2: 1 })
    expect(sheet.get(0, 1)).toBeUndefined()
    expect(sheet.get(0, 0)?.v).toBe('a')
    model.undo()
    expect(sheet.merges.length).toBe(0)
    expect(sheet.get(0, 1)?.v).toBe('b')
  })

  it('整列排序会裁剪到有内容的行并跳过表头', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: '数量' })
    sheet.setRaw(1, 0, { v: 3 })
    sheet.setRaw(2, 0, { v: 1 })
    sheet.setRaw(3, 0, { v: 2 })
    const ok = model.sortRange({ r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: 0 }, 0, true)
    expect(ok).toBe(true)
    expect([0, 1, 2, 3].map((r) => sheet.get(r, 0)?.v)).toEqual(['数量', 1, 2, 3])
  })

  it('筛选按显示值隐藏行并可清除', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: '产品' })
    sheet.setRaw(1, 0, { v: 'A' })
    sheet.setRaw(2, 0, { v: 'B' })
    sheet.setRaw(3, 0, { v: 'A' })
    model.setFilter({ r1: 0, c1: 0, r2: 3, c2: 0 })
    model.setFilterCondition(0, new Set(['A']))
    expect(sheet.rowAxis.isHidden(2)).toBe(true)
    expect(sheet.rowAxis.isHidden(1)).toBe(false)
    expect(sheet.rowAxis.isHidden(3)).toBe(false)
    expect(sheet.rowAxis.hiddenCount).toBe(1)
    model.clearFilter()
    expect(sheet.rowAxis.hiddenCount).toBe(0)
    expect(sheet.filterRange).toBeNull()
  })

  it('排序选区', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: 3 })
    sheet.setRaw(1, 0, { v: 1 })
    sheet.setRaw(2, 0, { v: 2 })
    model.sortRange({ r1: 0, c1: 0, r2: 2, c2: 0 }, 0, true)
    expect([0, 1, 2].map((r) => sheet.get(r, 0)?.v)).toEqual([1, 2, 3])
    model.undo()
    expect([0, 1, 2].map((r) => sheet.get(r, 0)?.v)).toEqual([3, 1, 2])
  })
})

describe('公式同步', () => {
  it('引擎未同步时先用文件里的缓存结果', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: 2 })
    sheet.setRaw(0, 1, { f: 'A1*10', v: 20 })
    // 未同步：直接读缓存值，避免导入后公式列空白
    expect(model.displayText(sheet, 0, 1)).toBe('20')
    model.syncAllFormulas()
    expect(model.displayText(sheet, 0, 1)).toBe('20')
  })

  it('分块同步与整表同步结果一致', async () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: 100 })
    for (let r = 1; r <= 120; r++) sheet.setRaw(r, 1, { f: `A1+${r}` })
    expect(sheet.formulaCount).toBe(120)
    let yields = 0
    await model.syncAllFormulasAsync(async () => {
      yields += 1
    })
    expect(yields).toBeGreaterThan(0)
    expect(model.displayText(sheet, 1, 1)).toBe('101')
    expect(model.displayText(sheet, 120, 1)).toBe('220')
  })

  it('外部工作簿引用保留缓存值，不显示 #ERROR!', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, {
      f: 'VLOOKUP(N8,[1]Item!$B$8:$I$1330,4,0)&-AV8',
      v: '缓存结果',
    })
    sheet.setRaw(0, 1, { f: 'A1&"!"' })
    model.syncAllFormulas()
    expect(model.displayText(sheet, 0, 0)).toBe('缓存结果')
    expect(model.displayText(sheet, 0, 1)).toBe('缓存结果!')
  })
})

describe('行列尺寸', () => {
  it('隐藏与取消隐藏行、列可撤销', () => {
    const { model, sheet } = setup()
    model.setRowsHidden([1, 2], true)
    expect(sheet.rowAxis.isHidden(1)).toBe(true)
    expect(sheet.rowAxis.isHidden(2)).toBe(true)
    model.undo()
    expect(sheet.rowAxis.isHidden(1)).toBe(false)
    model.setColsHidden([0], true)
    expect(sheet.colAxis.isHidden(0)).toBe(true)
    model.setColsHidden([0], false)
    expect(sheet.colAxis.isHidden(0)).toBe(false)
  })
  it('批量设置列宽只产生一条撤销记录', () => {
    const { model, sheet } = setup()
    model.setColWidth(0, 120)
    model.setColWidths([0, 1, 2], 200)
    expect([0, 1, 2].map((c) => sheet.colAxis.size(c))).toEqual([200, 200, 200])
    model.undo()
    expect(sheet.colAxis.size(0)).toBe(120)
    expect(sheet.colAxis.hasCustom(1)).toBe(false)
    expect(sheet.colAxis.size(2)).toBe(sheet.colAxis.defaultSize)
    model.redo()
    expect([0, 1, 2].map((c) => sheet.colAxis.size(c))).toEqual([200, 200, 200])
  })

  it('批量设置行高同样只有一条撤销记录', () => {
    const { model, sheet } = setup()
    const defaultHeight = sheet.rowAxis.defaultSize
    model.setRowHeights([1, 2, 3], 60)
    expect([1, 2, 3].map((r) => sheet.rowAxis.size(r))).toEqual([60, 60, 60])
    model.undo()
    expect(sheet.rowAxis.size(1)).toBe(defaultHeight)
    expect(sheet.rowAxis.hasCustom(1)).toBe(false)
  })
})

describe('选区与统计', () => {
  it('计算求和与平均', () => {
    const { model, sheet } = setup()
    sheet.setRaw(0, 0, { v: 10 })
    sheet.setRaw(1, 0, { v: 20 })
    sheet.setRaw(2, 0, { v: 30 })
    model.selectRange({ r1: 0, c1: 0, r2: 2, c2: 0 })
    const stats = model.selectionStats()
    expect(stats.numeric).toBe(3)
    expect(stats.sum).toBe(60)
    expect(stats.average).toBe(20)
    expect(stats.max).toBe(30)
  })

  it('合并区点击归一化到锚点', () => {
    const { model, sheet } = setup()
    sheet.addMerge({ r1: 1, c1: 1, r2: 3, c2: 2 })
    model.setSelection(2, 2)
    expect(model.selection.active).toEqual({ r: 1, c: 1 })
  })
})

describe('关联字段跳转', () => {
  function setupLink() {
    const workbook = new Workbook(false)
    const orders = workbook.addSheet('订单')
    const customers = workbook.addSheet('客户')
    orders.setRaw(0, 0, { v: 'A001' })
    orders.setRaw(1, 0, { v: 'A002' })
    orders.setRaw(2, 0, { v: ' A003 ' })
    customers.setRaw(0, 0, { v: 'A001' })
    customers.setRaw(1, 0, { v: 'A001' })
    customers.setRaw(2, 0, { v: ' A003 ' })
    customers.setRaw(3, 0, { v: 'A002' })
    const model = new EditorModel(workbook)
    const link = model.addLink(
      { sheetId: orders.id, col: 0, r1: 0, r2: 2 },
      { sheetId: customers.id, col: 0, r1: 0, r2: 3 },
    )
    return { workbook, orders, customers, model, link }
  }

  it('按显示值双向查找，并返回全部匹配行', () => {
    const { orders, customers, model, link } = setupLink()
    expect(link.id).toBeTruthy()
    expect(model.hasLinkAt(orders.id, 1, 0)).toBe(true)
    expect(model.hasLinkAt(orders.id, 3, 0)).toBe(false)

    const forward = model.lookupLinks(orders.id, 0, 0)
    expect(forward).toHaveLength(1)
    expect(forward[0].targetSheetId).toBe(customers.id)
    expect(forward[0].cells).toEqual([
      { r: 0, c: 0 },
      { r: 1, c: 0 },
    ])

    const backward = model.lookupLinks(customers.id, 3, 0)
    expect(backward[0].targetSheetId).toBe(orders.id)
    expect(backward[0].cells).toEqual([{ r: 1, c: 0 }])

    // 首尾空格会被忽略
    expect(model.lookupLinks(orders.id, 2, 0)[0].cells).toEqual([{ r: 2, c: 0 }])
    // 空值不建立关联
    expect(model.lookupLinks(orders.id, 9, 0)).toEqual([])
  })

  it('编辑关键列后索引自动失效', () => {
    const { orders, customers, model } = setupLink()
    expect(model.lookupLinks(orders.id, 1, 0)[0].cells).toHaveLength(1)
    model.setCellInput(customers, 3, 0, 'A009')
    expect(model.lookupLinks(orders.id, 1, 0)).toEqual([])
    expect(model.lookupLinks(orders.id, 0, 0)[0].cells).toHaveLength(2)
  })

  it('删除工作表时清理关联', () => {
    const { workbook, customers, model } = setupLink()
    expect(workbook.links).toHaveLength(1)
    model.removeSheet(customers.id)
    expect(workbook.links).toHaveLength(0)
  })
})
