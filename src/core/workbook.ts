import { Sheet } from './sheet'
import { StyleRegistry } from './style'

let sheetSeq = 0
let unnamedSeq = 0

/** 工作簿：多工作表 + 全局样式表 */
export class Workbook {
  sheets: Sheet[] = []
  styles = new StyleRegistry()

  constructor(withDefaultSheet = true) {
    if (withDefaultSheet) this.addSheet()
  }

  addSheet(name?: string, index = this.sheets.length): Sheet {
    const sheet = new Sheet(`s${++sheetSeq}`, this.nextSheetName(name))
    this.sheets.splice(Math.max(0, Math.min(index, this.sheets.length)), 0, sheet)
    this.styles.intern({})
    return sheet
  }

  removeSheet(id: string): boolean {
    if (this.sheets.length <= 1) return false
    const index = this.sheets.findIndex((s) => s.id === id)
    if (index < 0) return false
    this.sheets.splice(index, 1)
    return true
  }

  sheetById(id: string): Sheet | undefined {
    return this.sheets.find((s) => s.id === id)
  }

  nextSheetName(base?: string): string {
    const used = new Set(this.sheets.map((s) => s.name.toLowerCase()))
    let name = (base ?? '').trim()
    if (!name) {
      do {
        unnamedSeq += 1
        name = `工作表${unnamedSeq}`
      } while (used.has(name.toLowerCase()))
      return name
    }
    name = name.replace(/[\[\]:*?/\\]/g, '_').slice(0, 31)
    if (!used.has(name.toLowerCase())) return name
    let i = 2
    while (used.has(`${name} (${i})`.toLowerCase())) i++
    return `${name} (${i})`
  }

  uniqueSheetName(desired: string, excludeId?: string): string {
    const used = new Set(this.sheets.filter((s) => s.id !== excludeId).map((s) => s.name.toLowerCase()))
    let name = desired.trim().replace(/[\[\]:*?/\\]/g, '_').slice(0, 31) || '工作表'
    if (!used.has(name.toLowerCase())) return name
    let i = 2
    while (used.has(`${name} (${i})`.toLowerCase())) i++
    return `${name} (${i})`
  }
}
