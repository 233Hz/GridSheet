import { clamp } from './types'
import { perfLogIfSlow, perfNow } from './perfLog'

/**
 * 一维尺寸轴：带稀疏覆盖值的行高 / 列宽管理。
 * 默认尺寸 + 少量覆盖值，用前缀增量 + 二分查找实现 O(log k) 的偏移换算，
 * 即使有 100 万行也不会产生前缀和数组。
 */
export class Axis {
  private sizes = new Map<number, number>()
  /** 被筛选隐藏的行 / 列：尺寸视为 0 */
  private hidden = new Set<number>()
  private hiddenSorted: number[] = []
  private keys: number[] = []
  private deltas: number[] = []
  private dirty = true

  constructor(
    public readonly count: number,
    public readonly defaultSize: number,
    public readonly minSize: number,
  ) {}

  get overrides(): ReadonlyMap<number, number> {
    return this.sizes
  }

  get sizeCount(): number {
    return this.sizes.size
  }

  size(index: number): number {
    if (this.hidden.has(index)) return 0
    return this.sizes.get(index) ?? this.defaultSize
  }

  isHidden(index: number): boolean {
    return this.hidden.has(index)
  }

  setHidden(index: number, hidden: boolean): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) return
    if (hidden) {
      if (this.hidden.has(index)) return
      this.hidden.add(index)
    } else {
      if (!this.hidden.delete(index)) return
    }
    this.dirty = true
  }

  clearHidden(): void {
    if (!this.hidden.size) return
    this.hidden.clear()
    this.dirty = true
  }

  get hiddenCount(): number {
    return this.hidden.size
  }

  /** 当前隐藏索引的只读集合（序列化 / 结构操作时复制） */
  hiddenIndices(): ReadonlySet<number> {
    return this.hidden
  }

  /** 向后找到第一个可见索引（O(log n)，适合大段隐藏行） */
  nextVisible(index: number): number {
    let current = clamp(index, 0, this.count - 1)
    if (!this.hidden.has(current)) return current
    this.ensure()
    const keys = this.hiddenSorted
    let lo = 0
    let hi = keys.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (keys[mid] < current) lo = mid + 1
      else hi = mid
    }
    if (lo >= keys.length || keys[lo] !== current) return current
    const diff = keys[lo] - lo
    let low = lo
    let high = keys.length - 1
    let end = lo
    while (low <= high) {
      const mid = (low + high) >> 1
      if (keys[mid] - mid === diff) {
        end = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return Math.min(this.count - 1, keys[end] + 1)
  }

  /** 向前找到第一个可见索引 */
  prevVisible(index: number): number {
    let current = clamp(index, 0, this.count - 1)
    if (!this.hidden.has(current)) return current
    this.ensure()
    const keys = this.hiddenSorted
    let lo = 0
    let hi = keys.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (keys[mid] <= current) lo = mid + 1
      else hi = mid
    }
    const pos = lo - 1
    if (pos < 0 || keys[pos] !== current) return current
    const diff = keys[pos] - pos
    let low = 0
    let high = pos
    let start = pos
    while (low <= high) {
      const mid = (low + high) >> 1
      if (keys[mid] - mid === diff) {
        start = mid
        high = mid - 1
      } else {
        low = mid + 1
      }
    }
    return Math.max(0, keys[start] - 1)
  }

  hasCustom(index: number): boolean {
    return this.sizes.has(index)
  }

  setSize(index: number, size: number): void {
    if (!Number.isFinite(size)) return
    const next = Math.max(this.minSize, Math.round(size))
    if (next === this.defaultSize) this.sizes.delete(index)
    else this.sizes.set(index, next)
    this.dirty = true
  }

  resetSize(index: number): void {
    if (this.sizes.delete(index)) this.dirty = true
  }

  resetAll(): void {
    this.sizes.clear()
    this.dirty = true
  }

  private ensure(): void {
    if (!this.dirty) return
    const start = perfNow()
    this.hiddenSorted = [...this.hidden].sort((a, b) => a - b)
    const keySet = new Set<number>(this.sizes.keys())
    for (const index of this.hidden) keySet.add(index)
    this.keys = [...keySet].sort((a, b) => a - b)
    this.deltas = new Array(this.keys.length)
    let acc = 0
    for (let i = 0; i < this.keys.length; i++) {
      const index = this.keys[i]
      const effective = this.hidden.has(index) ? 0 : (this.sizes.get(index) as number)
      acc += effective - this.defaultSize
      this.deltas[i] = acc
    }
    this.dirty = false
    perfLogIfSlow('axis.ensure', start, 5, {
      count: this.count,
      hidden: this.hidden.size,
      sizes: this.sizes.size,
      keys: this.keys.length,
    })
  }

  /** 索引 i 之前（不含 i）累计的尺寸修正量 */
  private deltaBefore(index: number): number {
    let lo = 0
    let hi = this.keys.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (this.keys[mid] < index) lo = mid + 1
      else hi = mid
    }
    return lo === 0 ? 0 : this.deltas[lo - 1]
  }

  /** 索引 i 的起始像素偏移 */
  offset(index: number): number {
    if (index <= 0) return 0
    if (index > this.count) index = this.count
    this.ensure()
    return index * this.defaultSize + this.deltaBefore(index)
  }

  total(): number {
    return this.offset(this.count)
  }

  /** 像素位置所在的索引（返回 [0, count-1]） */
  indexAt(px: number): number {
    if (px <= 0) return 0
    this.ensure()
    let lo = 0
    let hi = this.count - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.offset(mid) <= px) lo = mid
      else hi = mid - 1
    }
    return clamp(lo, 0, this.count - 1)
  }

  /** 返回区间 [start, count) 内所有覆盖项，用于序列化 */
  overridesIn(start = 0, end = this.count): Array<[number, number]> {
    const out: Array<[number, number]> = []
    for (const [k, v] of this.sizes) {
      if (k >= start && k < end) out.push([k, v])
    }
    out.sort((a, b) => a[0] - b[0])
    return out
  }

  load(entries: Array<[number, number]>): void {
    this.sizes.clear()
    for (const [k, v] of entries) {
      if (k >= 0 && k < this.count && v > 0) this.sizes.set(k, v)
    }
    this.dirty = true
  }

  clone(): Axis {
    const axis = new Axis(this.count, this.defaultSize, this.minSize)
    axis.load([...this.sizes.entries()])
    return axis
  }
}
