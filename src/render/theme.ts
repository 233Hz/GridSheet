export interface GridTheme {
  background: string
  text: string
  gridLine: string
  headerBg: string
  headerText: string
  headerActiveBg: string
  headerActiveText: string
  headerBorder: string
  border: string
  selectionFill: string
  selectionBorder: string
  findCellBg: string
  dupCellBg: string
  dupBorder: string
  activeBorder: string
  handle: string
  handleBorder: string
  scrollTrack: string
  scrollThumb: string
  scrollThumbHover: string
  freezeLine: string
  fontFamily: string
  danger: string
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export function readGridTheme(): GridTheme {
  return {
    background: cssVar('--grid-bg', '#ffffff'),
    text: cssVar('--grid-text', '#111111'),
    gridLine: cssVar('--grid-line', '#ececec'),
    headerBg: cssVar('--header-bg', '#f5f5f5'),
    headerText: cssVar('--header-text', '#666666'),
    headerActiveBg: cssVar('--header-active-bg', '#ebebeb'),
    headerActiveText: cssVar('--header-active-text', '#111111'),
    headerBorder: cssVar('--header-border', '#e5e5e5'),
    border: cssVar('--border', '#e5e5e5'),
    selectionFill: cssVar('--selection-fill', 'rgba(17, 17, 17, 0.06)'),
    selectionBorder: cssVar('--selection-border', '#111111'),
    findCellBg: cssVar('--find-cell-bg', 'rgba(17, 17, 17, 0.16)'),
    dupCellBg: cssVar('--dup-cell-bg', 'rgba(17, 17, 17, 0.24)'),
    dupBorder: cssVar('--dup-border', '#111111'),
    activeBorder: cssVar('--active-border', '#111111'),
    handle: cssVar('--handle', '#111111'),
    handleBorder: cssVar('--handle-border', '#ffffff'),
    scrollTrack: cssVar('--scroll-track', 'rgba(17, 17, 17, 0.05)'),
    scrollThumb: cssVar('--scroll-thumb', 'rgba(17, 17, 17, 0.28)'),
    scrollThumbHover: cssVar('--scroll-thumb-hover', 'rgba(17, 17, 17, 0.45)'),
    freezeLine: cssVar('--freeze-line', '#999999'),
    fontFamily: cssVar('--grid-font', "'Inter', 'Helvetica Neue', 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif"),
    danger: cssVar('--danger', '#111111'),
  }
}
