import { useEffect } from 'react'
import { HeaderBar } from './components/HeaderBar'
import { Toolbar } from './components/Toolbar'
import { FormulaBar } from './components/FormulaBar'
import { GridSurface } from './components/GridSurface'
import { SheetTabs } from './components/SheetTabs'
import { StatusBar } from './components/StatusBar'
import { FindDialog } from './components/FindDialog'
import { ContextMenu } from './components/ContextMenu'
import { FilterMenu } from './components/FilterMenu'
import { CompareDialog } from './components/CompareDialog'
import { useEditorStore } from './store/editorStore'

export default function App() {
  const toast = useEditorStore((state) => state.toast)
  const loading = useEditorStore((state) => state.loading)

  useEffect(() => {
    const closeMenu = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      const store = useEditorStore.getState()
      if (!target?.closest('.context-menu')) store.closeContextMenu()
      if (!target?.closest('.filter-menu')) store.closeFilterMenu()
    }
    document.addEventListener('pointerdown', closeMenu)
    return () => document.removeEventListener('pointerdown', closeMenu)
  }, [])

  return (
    <div
      className="app"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        const file = event.dataTransfer.files?.[0]
        if (!file) return
        const store = useEditorStore.getState()
        if (/\.(xlsx|xlsm|xls)$/i.test(file.name)) {
          void file.arrayBuffer().then((buffer) => store.openXlsxBuffer(buffer, file.name))
        } else if (/\.csv$/i.test(file.name)) {
          void file.text().then((text) => store.importCsvText(text, file.name))
        } else {
          store.notify('仅支持 .xlsx / .csv 文件')
        }
      }}
    >
      <HeaderBar />
      <Toolbar />
      <FormulaBar />
      <GridSurface />
      <SheetTabs />
      <StatusBar />
      <FindDialog />
      <FilterMenu />
      <CompareDialog />
      <ContextMenu />
      {toast ? (
        <div className="toast" key={toast.id}>
          {toast.text}
        </div>
      ) : null}
      {loading ? (
        <div className="loading-overlay">
          <div className="loading-card">
            <span className="spinner" />
            {loading}
          </div>
        </div>
      ) : null}
    </div>
  )
}
