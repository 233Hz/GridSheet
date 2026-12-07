import type { BorderSide, Borders, CellStyle, NumberFormatId } from './types'

export const DEFAULT_FONT_SIZE = 12
export const DEFAULT_FONT_FAMILY = "'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif"

const VALID_NUM_FMTS: NumberFormatId[] = [
  'general',
  'number',
  'integer',
  'currency',
  'percent',
  'date',
  'datetime',
  'time',
  'scientific',
  'text',
]

function sideKey(side: BorderSide | undefined): string {
  if (!side || side.style === 'none') return ''
  return side.style + ':' + side.color
}

/** 稳定序列化，用于样式去重 */
export function styleKey(style: CellStyle): string {
  const b: Borders | undefined = style.borders
  return [
    style.bold ? 1 : 0,
    style.italic ? 1 : 0,
    style.underline ? 1 : 0,
    style.strike ? 1 : 0,
    style.fontSize ?? '',
    style.fontFamily ?? '',
    style.color ?? '',
    style.bg ?? '',
    style.hAlign ?? '',
    style.vAlign ?? '',
    style.wrap ? 1 : 0,
    style.numFmt ?? '',
    b ? `${sideKey(b.top)}|${sideKey(b.right)}|${sideKey(b.bottom)}|${sideKey(b.left)}` : '',
  ].join(';')
}

export function isEmptyStyle(style: CellStyle): boolean {
  return styleKey(style) === styleKey({})
}

export function mergeStyle(base: CellStyle | undefined, patch: Partial<CellStyle>): CellStyle {
  const next: CellStyle = { ...(base ?? {}), ...patch }
  if (patch.borders) {
    next.borders = { ...(base?.borders ?? {}), ...patch.borders }
  }
  // 去掉 undefined 字段，保证序列化稳定
  for (const k of Object.keys(next) as Array<keyof CellStyle>) {
    if (next[k] === undefined) delete next[k]
  }
  if (next.borders) {
    const borders = next.borders
    for (const k of Object.keys(borders) as Array<keyof Borders>) {
      if (!borders[k] || borders[k]!.style === 'none') delete borders[k]
    }
    if (Object.keys(borders).length === 0) delete next.borders
  }
  if (next.numFmt === 'general') delete next.numFmt
  return next
}

export function styleEquals(a: CellStyle | undefined, b: CellStyle | undefined): boolean {
  return styleKey(a ?? {}) === styleKey(b ?? {})
}

export class StyleRegistry {
  private styles: CellStyle[] = [{}]
  private ids = new Map<string, number>([[styleKey({}), 0]])

  intern(style: CellStyle): number {
    const key = styleKey(style)
    const existing = this.ids.get(key)
    if (existing !== undefined) return existing
    const id = this.styles.length
    this.styles.push(deepFreeze(style))
    this.ids.set(key, id)
    return id
  }

  get(id: number | undefined): CellStyle {
    if (id === undefined) return EMPTY_STYLE
    return this.styles[id] ?? EMPTY_STYLE
  }

  toJSON(): CellStyle[] {
    return this.styles
  }

  /** 按原数组下标恢复，保证单元格引用的样式 id 不偏移 */
  load(styles: CellStyle[]): void {
    this.styles = [EMPTY_STYLE]
    this.ids = new Map([[styleKey({}), 0]])
    for (let i = 1; i < styles.length; i++) {
      const raw = styles[i]
      const style = raw && typeof raw === 'object' ? sanitizeStyle(raw) : {}
      const key = styleKey(style)
      if (!this.ids.has(key)) this.ids.set(key, i)
      this.styles.push(deepFreeze(style))
    }
  }

  get count(): number {
    return this.styles.length
  }
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj as Record<string, unknown>)) deepFreeze(v)
    Object.freeze(obj)
  }
  return obj
}

export const EMPTY_STYLE: CellStyle = deepFreeze({})

function sanitizeStyle(raw: Partial<CellStyle>): CellStyle {
  const style: CellStyle = {}
  if (raw.bold) style.bold = true
  if (raw.italic) style.italic = true
  if (raw.underline) style.underline = true
  if (raw.strike) style.strike = true
  if (typeof raw.fontSize === 'number' && raw.fontSize > 0 && raw.fontSize < 200) style.fontSize = raw.fontSize
  if (typeof raw.fontFamily === 'string' && raw.fontFamily) style.fontFamily = raw.fontFamily
  if (typeof raw.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw.color)) style.color = raw.color
  if (typeof raw.bg === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw.bg)) style.bg = raw.bg
  if (raw.hAlign === 'left' || raw.hAlign === 'center' || raw.hAlign === 'right') style.hAlign = raw.hAlign
  if (raw.vAlign === 'top' || raw.vAlign === 'middle' || raw.vAlign === 'bottom') style.vAlign = raw.vAlign
  if (raw.wrap) style.wrap = true
  if (raw.numFmt && VALID_NUM_FMTS.includes(raw.numFmt)) style.numFmt = raw.numFmt
  if (raw.borders) {
    const borders: Borders = {}
    for (const k of ['top', 'right', 'bottom', 'left'] as const) {
      const side = raw.borders[k]
      if (side && side.style !== 'none' && typeof side.color === 'string') {
        borders[k] = { style: side.style, color: side.color }
      }
    }
    if (Object.keys(borders).length) style.borders = borders
  }
  return style
}
