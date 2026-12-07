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
    text: cssVar('--grid-text', '#1f2937'),
    gridLine: cssVar('--grid-line', '#e6e8ef'),
    headerBg: cssVar('--header-bg', '#f7f8fb'),
    headerText: cssVar('--header-text', '#64748b'),
    headerActiveBg: cssVar('--header-active-bg', '#e6e9ff'),
    headerActiveText: cssVar('--header-active-text', '#4338ca'),
    headerBorder: cssVar('--header-border', '#dcdfe8'),
    border: cssVar('--border', '#dcdfe8'),
    selectionFill: cssVar('--selection-fill', 'rgba(79, 70, 229, 0.10)'),
    selectionBorder: cssVar('--selection-border', '#4f46e5'),
    activeBorder: cssVar('--active-border', '#4338ca'),
    handle: cssVar('--handle', '#4338ca'),
    handleBorder: cssVar('--handle-border', '#ffffff'),
    scrollTrack: cssVar('--scroll-track', 'rgba(15, 23, 42, 0.04)'),
    scrollThumb: cssVar('--scroll-thumb', 'rgba(100, 116, 139, 0.42)'),
    scrollThumbHover: cssVar('--scroll-thumb-hover', 'rgba(71, 85, 105, 0.65)'),
    freezeLine: cssVar('--freeze-line', '#94a3b8'),
    fontFamily: cssVar('--grid-font', "'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif"),
    danger: cssVar('--danger', '#e11d48'),
  }
}
