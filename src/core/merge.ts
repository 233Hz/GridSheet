import { keyCol, keyRow } from './types'
import type { Cell } from './types'
import type { Sheet } from './sheet'
import { Workbook } from './workbook'

const QUOTED_SHEET_REF = /'((?:[^']|'')+)'!/g
const BARE_SHEET_REF = /(^|[^\p{L}\p{N}_.'])([\p{L}_][\p{L}\p{N}_.]*)!/gu

/**
 * 追加工作表时，若工作表因重名被改名，同步改写公式中的表名引用。
 * 只处理 `Sheet!A1` 与 `'Sheet Name'!A1` 两种常见写法，区域引用保持原样。
 */
export function rewriteSheetRefs(formula: string, renames: Map<string, string>): string {
  if (!renames.size) return formula
  let out = formula.replace(QUOTED_SHEET_REF, (match, raw: string) => {
    const name = raw.replace(/''/g, "'")
    const next = renames.get(name)
    return next ? `'${next.replace(/'/g, "''")}'!` : match
  })
  out = out.replace(BARE_SHEET_REF, (match, prefix: string, name: string) => {
    const next = renames.get(name)
    return next ? `${prefix}'${next.replace(/'/g, "''")}'!` : match
  })
  return out
}

/**
 * 把 source 中指定的工作表复制到 target 末尾。
 * 复制单元格、样式、合并、冻结、行列尺寸与工作表颜色；重名时自动改名并改写公式引用。
 */
export function appendSheets(target: Workbook, source: Workbook, sheetIds: string[]): Sheet[] {
  const selected = sheetIds
    .map((id) => source.sheetById(id))
    .filter((sheet): sheet is Sheet => Boolean(sheet))

  // 预留目标工作簿已有名称，按顺序模拟改名，避免两个源表改名后再次重名
  const reserved = new Workbook(false)
  for (const sheet of target.sheets) reserved.addSheet(sheet.name)
  const renames = new Map<string, string>()
  for (const sheet of selected) {
    const next = reserved.addSheet(sheet.name).name
    if (next !== sheet.name) renames.set(sheet.name, next)
  }

  return selected.map((src) => {
    const dst = target.addSheet(renames.get(src.name) ?? src.name)
    dst.color = src.color
    dst.freezeRows = src.freezeRows
    dst.freezeCols = src.freezeCols

    for (const [key, cell] of src.cells) {
      const next: Cell = {}
      if (cell.v !== undefined) next.v = cell.v
      if (cell.f !== undefined) next.f = rewriteSheetRefs(cell.f, renames)
      if (cell.s !== undefined) next.s = target.styles.intern(source.styles.get(cell.s))
      if (next.v === undefined && next.f === undefined && next.s === undefined) continue
      dst.setRaw(keyRow(key), keyCol(key), next)
    }

    dst.setMerges(src.merges)
    for (const [col, width] of src.colAxis.overridesIn()) dst.colAxis.setSize(col, width)
    for (const [row, height] of src.rowAxis.overridesIn()) dst.rowAxis.setSize(row, height)
    return dst
  })
}
