/**
 * 唯一值 / 重复值校验：纯数据逻辑，不依赖 DOM / React。
 *
 * 调用方负责把区域内的单元格读成「位置 + 显示文本」，这里只做归一化与分组统计，
 * 因此可以单独测试，也可以被查找、筛选等其它功能复用。
 */

export type DupMode = 'duplicate' | 'unique'
/** column: 每列独立校验；all: 整个选区的值放在一起比较 */
export type DupScope = 'column' | 'all'

export interface DupCellRef {
  r: number
  c: number
}

export interface DupInputCell extends DupCellRef {
  /** 单元格显示文本（公式已求值） */
  text: string
}

export interface DupOptions {
  mode: DupMode
  scope: DupScope
  /** 区分大小写（默认不区分，与 Excel 的重复值判断一致） */
  caseSensitive: boolean
  /** 忽略值前后的空白 */
  trim: boolean
  /** 每组最多保留的单元格位置（count 仍是真实次数） */
  maxCellsPerGroup?: number
  /** 最多返回的组数 */
  maxGroups?: number
  /** 返回的高亮单元格上限 */
  maxMarked?: number
}

export interface DupGroup {
  /** 组所在列；跨列整体比较时为 -1 */
  col: number
  /** 展示文本（组内第一次出现的原始文本） */
  text: string
  /** 真实出现次数 */
  count: number
  /** 单元格位置（可能被截断，见 truncated） */
  cells: DupCellRef[]
  /** 组内位置是否被截断 */
  truncated: boolean
}

export interface DupAnalysis {
  /** 参与比较的有效值数量（空值与纯空白不计） */
  compared: number
  /** 命中组的真实数量（不受 maxGroups 影响） */
  groupCount: number
  /** 被标记的单元格真实总数 */
  markedCount: number
  /** 命中组：重复值按次数降序，唯一值按列、文本升序 */
  groups: DupGroup[]
  /** 用于画布高亮的单元格（可能截断） */
  marked: DupCellRef[]
  /** 是否存在任何截断（组数 / 组内位置 / 高亮数量） */
  truncated: boolean
}

export const DUP_MAX_GROUPS = 500
export const DUP_MAX_CELLS_PER_GROUP = 200
export const DUP_MAX_MARKED = 20_000

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function compareGroups(a: DupGroup, b: DupGroup): number {
  if (a.count !== b.count) return b.count - a.count
  if (a.col !== b.col) return a.col - b.col
  return collator.compare(a.text, b.text)
}

/**
 * 统计重复值 / 唯一值。
 *
 * - 空字符串（含 trim 后为空）不参与比较，避免空单元格被当成重复项。
 * - 按列比较时，同一份文本在不同列互不影响。
 * - 结果按次数、列、文本排序，保证多次校验顺序稳定。
 */
export function analyzeDuplicates(
  cells: Iterable<DupInputCell>,
  options: DupOptions,
): DupAnalysis {
  const maxGroups = Math.max(1, options.maxGroups ?? DUP_MAX_GROUPS)
  const maxCellsPerGroup = Math.max(1, options.maxCellsPerGroup ?? DUP_MAX_CELLS_PER_GROUP)
  const maxMarked = Math.max(1, options.maxMarked ?? DUP_MAX_MARKED)

  interface Bucket {
    col: number
    text: string
    count: number
    cells: DupCellRef[]
  }

  const buckets = new Map<string, Bucket>()
  let compared = 0

  for (const cell of cells) {
    const text = options.trim ? cell.text.trim() : cell.text
    if (!text) continue
    compared++
    const normalized = options.caseSensitive ? text : text.toLowerCase()
    const dedupeKey = options.scope === 'column' ? `${cell.c}\u0000${normalized}` : normalized
    let bucket = buckets.get(dedupeKey)
    if (!bucket) {
      bucket = {
        col: options.scope === 'column' ? cell.c : -1,
        text,
        count: 0,
        cells: [],
      }
      buckets.set(dedupeKey, bucket)
    }
    bucket.count++
    if (bucket.cells.length < maxCellsPerGroup) {
      bucket.cells.push({ r: cell.r, c: cell.c })
    }
  }

  const groups: DupGroup[] = []
  let groupCount = 0
  let markedCount = 0
  let truncated = false

  for (const bucket of buckets.values()) {
    const matched = options.mode === 'duplicate' ? bucket.count >= 2 : bucket.count === 1
    if (!matched) continue
    groupCount++
    markedCount += bucket.count
    if (bucket.cells.length < bucket.count) truncated = true
    if (groups.length >= maxGroups) {
      truncated = true
      continue
    }
    groups.push({
      col: bucket.col,
      text: bucket.text,
      count: bucket.count,
      cells: bucket.cells,
      truncated: bucket.cells.length < bucket.count,
    })
  }

  groups.sort(compareGroups)

  const marked: DupCellRef[] = []
  for (const group of groups) {
    for (const cell of group.cells) {
      if (marked.length >= maxMarked) break
      marked.push(cell)
    }
    if (marked.length >= maxMarked) break
  }
  if (marked.length < markedCount) truncated = true

  return { compared, groupCount, markedCount, groups, marked, truncated }
}
