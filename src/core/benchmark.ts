import { Workbook } from './workbook'

/**
 * 生成压测工作簿：默认 200,000 行 × 6 列。
 * 只写入字面值，不触发公式引擎同步，因此生成速度取决于内存写入。
 */
export function createBenchmarkWorkbook(rows = 200_000): Workbook {
  const wb = new Workbook(false)
  const sheet = wb.addSheet('压测 20 万行')
  const headerStyle = wb.styles.intern({
    bold: true,
    color: '#ffffff',
    bg: '#0f172a',
    hAlign: 'center',
    vAlign: 'middle',
  })
  const intStyle = wb.styles.intern({ numFmt: 'integer' })
  const dateStyle = wb.styles.intern({ numFmt: 'date' })
  const moneyStyle = wb.styles.intern({ numFmt: 'currency' })

  const headers = ['编号', '日期', '地区', '销售额', '成本', '利润']
  headers.forEach((h, c) => sheet.loadCell(0, c, { v: h, s: headerStyle }))
  sheet.rowAxis.setSize(0, 30)
  sheet.freezeRows = 1
  const widths = [90, 110, 100, 130, 130, 130]
  widths.forEach((w, c) => sheet.colAxis.setSize(c, w))

  const regions = ['华东', '华北', '华南', '西南', '东北', '西北', '华中']
  const base = Date.UTC(2024, 0, 1)
  const epoch = Date.UTC(1899, 11, 30)
  const dayBase = (base - epoch) / 86_400_000

  for (let i = 0; i < rows; i++) {
    const r = i + 1
    const amount = 120 + ((i * 37) % 8800) + ((i % 13) * 9.5)
    const cost = amount * (0.45 + ((i % 9) / 40))
    sheet.loadCell(r, 0, { v: i + 1, s: intStyle })
    sheet.loadCell(r, 1, { v: dayBase + (i % 900), s: dateStyle })
    sheet.loadCell(r, 2, { v: regions[i % regions.length] })
    sheet.loadCell(r, 3, { v: Math.round(amount * 100) / 100, s: moneyStyle })
    sheet.loadCell(r, 4, { v: Math.round(cost * 100) / 100, s: moneyStyle })
    sheet.loadCell(r, 5, { v: Math.round((amount - cost) * 100) / 100, s: moneyStyle })
  }
  return wb
}
