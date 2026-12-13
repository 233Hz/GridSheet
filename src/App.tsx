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
import { DupDialog } from './components/DupDialog'
import { ImportDialog } from './components/ImportDialog'
import { RelationBar } from './components/RelationBar'
import { CompareBar } from './components/CompareBar'
import { useEditorStore } from './store/editorStore'

export default function App() {
  const toast = useEditorStore((state) => state.toast)
  const loading = useEditorStore((state) => state.loading)
  const loadingProgress = useEditorStore((state) => state.loadingProgress)
  const loadingCancelable = useEditorStore((state) => state.loadingCancelable)
  const cancelLoading = useEditorStore((state) => state.cancelLoading)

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
        const files = Array.from(event.dataTransfer.files ?? [])
        if (!files.length) return
        const store = useEditorStore.getState()
        if (store.importDialog) return
        if (files.every((file) => /\.csv$/i.test(file.name))) {
          store.openCsvFiles(files)
          return
        }
        const file = files[0]
        if (/\.(xlsx|xlsm|xls)$/i.test(file.name)) {
          void file.arrayBuffer().then((buffer) => store.openXlsxBuffer(buffer, file.name))
        } else if (/\.csv$/i.test(file.name)) {
          store.openCsvFiles([file])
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
      <DupDialog />
      <ImportDialog />
      <RelationBar />
      <CompareBar />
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
            <div className="loading-body">
              <span>{loading}</span>
              {loadingProgress !== null ? (
                <div
                  className="loading-progress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(loadingProgress * 100)}
                >
                  <div
                    className="loading-progress-fill"
                    style={{ width: `${Math.round(loadingProgress * 100)}%` }}
                  />
                </div>
              ) : null}
            </div>
            {loadingCancelable ? (
              <button type="button" className="btn" onClick={cancelLoading}>
                取消
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
