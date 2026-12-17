/** 环形方阵：把 N×N 个源数据按“内圈 → 外圈”顺时针排成 N×N 方阵 */

export interface RingPlacement {
  /** 目标区域内相对行 / 列（0 起） */
  r: number
  c: number
  /** 距外边缘的圈层：0 = 最外圈，1 = 中圈，2 = 内圈…… */
  ring: number
  /** 源数据中的序号（0 起，按源选区从左到右、从上到下） */
  order: number
}

/** 从外到内的圈层底色：橙 / 黄 / 蓝，更多圈层循环使用 */
export const RING_COLORS = ['#f4b183', '#ffd966', '#9dc3e6'] as const

export function ringColor(depth: number): string {
  return RING_COLORS[((depth % RING_COLORS.length) + RING_COLORS.length) % RING_COLORS.length]
}

/** 若单元格数量是完全平方数且边长 ≥ 2，返回边长；否则返回 null */
export function squareSizeForCount(count: number): number | null {
  if (!Number.isInteger(count) || count < 4) return null
  const size = Math.round(Math.sqrt(count))
  return size >= 2 && size * size === count ? size : null
}

/**
 * 生成 N×N 环形方阵的落位顺序（数组下标即源数据序号）。
 *
 * 与参考图一致：
 * - 最内圈 2×2 从左上角开始顺时针：1 2 / 4 3
 * - 其余各圈从顶边中线右侧开始顺时针绕行
 *   （6×6 外圈从第一行第 4 列开始，4×4 中圈从第一行第 3 列开始）
 */
export function buildRingLayout(size: number): RingPlacement[] {
  if (!Number.isInteger(size) || size < 2) return []
  const placements: RingPlacement[] = []
  let order = 0
  const start = size % 2 === 0 ? 2 : 1
  for (let ringSize = start; ringSize <= size; ringSize += 2) {
    const offset = (size - ringSize) / 2
    const coords: Array<[number, number]> = []
    if (ringSize === 1) {
      coords.push([0, 0])
    } else if (ringSize === 2) {
      coords.push([0, 0], [0, 1], [1, 1], [1, 0])
    } else {
      const half = Math.floor(ringSize / 2)
      for (let c = half; c <= ringSize - 1; c++) coords.push([0, c])
      for (let r = 1; r <= ringSize - 1; r++) coords.push([r, ringSize - 1])
      for (let c = ringSize - 2; c >= 0; c--) coords.push([ringSize - 1, c])
      for (let r = ringSize - 2; r >= 0; r--) coords.push([r, 0])
      for (let c = 1; c <= half - 1; c++) coords.push([0, c])
    }
    const depth = (size - ringSize) / 2
    for (const [lr, lc] of coords) {
      placements.push({ r: offset + lr, c: offset + lc, ring: depth, order })
      order++
    }
  }
  return placements
}
