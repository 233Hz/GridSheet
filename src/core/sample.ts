import { Workbook } from './workbook'

/** 首次打开时的示例工作簿（含公式、格式、合并、冻结） */
export function createSampleWorkbook(): Workbook {
  const wb = new Workbook(false)
  const styles = wb.styles

  const headerStyle = styles.intern({
    bold: true,
    color: '#ffffff',
    bg: '#4f46e5',
    hAlign: 'center',
    vAlign: 'middle',
  })
  const titleStyle = styles.intern({
    bold: true,
    fontSize: 16,
    color: '#1f2937',
    vAlign: 'middle',
  })
  const moneyStyle = styles.intern({ numFmt: 'currency' })
  const percentStyle = styles.intern({ numFmt: 'percent' })
  const intStyle = styles.intern({ numFmt: 'integer' })
  const dateStyle = styles.intern({ numFmt: 'date' })
  const mutedStyle = styles.intern({ color: '#64748b' })

  const sheet = wb.addSheet('销售报表')
  sheet.freezeRows = 2
  sheet.colAxis.setSize(0, 120)
  sheet.colAxis.setSize(1, 150)
  sheet.colAxis.setSize(2, 90)
  sheet.colAxis.setSize(3, 110)
  sheet.colAxis.setSize(4, 130)
  sheet.colAxis.setSize(5, 100)
  sheet.rowAxis.setSize(0, 40)
  sheet.rowAxis.setSize(1, 34)

  sheet.setRaw(0, 0, { v: '2026 年上半年销售概览', s: titleStyle })
  sheet.addMerge({ r1: 0, c1: 0, r2: 0, c2: 5 })

  const headers = ['日期', '产品', '数量', '单价', '销售额', '占比']
  headers.forEach((h, i) => sheet.setRaw(1, i, { v: h, s: headerStyle }))

  const products = ['无线耳机', '机械键盘', '显示器', '人体工学椅', '笔记本支架', '摄像头']
  const base = Date.UTC(2026, 0, 5)
  for (let i = 0; i < 24; i++) {
    const r = i + 2
    const date = new Date(base + i * 2 * 86400000)
    const serial = (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(1899, 11, 30)) / 86400000
    sheet.setRaw(r, 0, { v: serial, s: dateStyle })
    sheet.setRaw(r, 1, { v: products[i % products.length] })
    sheet.setRaw(r, 2, { v: 8 + ((i * 7) % 25), s: intStyle })
    sheet.setRaw(r, 3, { v: 39 + ((i * 13) % 900) })
    sheet.setRaw(r, 4, { f: `C${r + 1}*D${r + 1}`, s: moneyStyle })
  }
  sheet.setRaw(26, 0, { v: '合计', s: styles.intern({ bold: true }) })
  sheet.setRaw(26, 4, { f: 'SUM(E3:E26)', s: moneyStyle })
  sheet.setRaw(27, 0, { v: '平均单价', s: mutedStyle })
  sheet.setRaw(27, 4, { f: 'AVERAGE(D3:D26)', s: moneyStyle })
  sheet.setRaw(28, 0, { v: '最高销售额', s: mutedStyle })
  sheet.setRaw(28, 4, { f: 'MAX(E3:E26)', s: moneyStyle })
  for (let r = 2; r < 26; r++) {
    sheet.setRaw(r, 5, { f: `E${r + 1}/E27`, s: percentStyle })
  }

  const help = wb.addSheet('使用说明')
  help.colAxis.setSize(0, 620)
  help.rowAxis.setSize(0, 46)
  help.setRaw(0, 0, { v: '格子 · 纯前端高性能表格编辑器', s: styles.intern({ bold: true, fontSize: 18 }) })
  const lines = [
    '双击单元格或直接输入即可编辑，Alt+Enter 换行，Esc 取消。',
    '支持 Excel 公式：=SUM(A1:A10)、=IF(...)、跨表引用 =\'销售报表\'!E3。',
    '选中区域右下角的填充柄可拖拽，自动识别数字、日期与「Item 1」序列。',
    'Ctrl+C / Ctrl+V 与 Excel、Google Sheets 互通；Ctrl+Z 撤销，Ctrl+Y 重做。',
    '工具栏可设置字体样式、颜色、边框、数字格式，支持合并、冻结与排序。',
    '文件菜单可导入 / 导出 xlsx 与 CSV，编辑内容会自动保存在本地浏览器。',
    '压测：文件 → 生成 20 万行测试数据，验证大表滚动性能。',
  ]
  lines.forEach((text, i) => {
    help.setRaw(i + 2, 0, { v: text, s: styles.intern({ wrap: true, vAlign: 'middle' }) })
    help.rowAxis.setSize(i + 2, 34)
  })
  return wb
}
