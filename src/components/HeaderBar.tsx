import { useRef, useState } from 'react'
import {
  Bug,
  Download,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Gauge,
  Moon,
  Save,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react'
import { getModel, useEditorStore } from '../store/editorStore'
import { Dropdown, MenuItem, MenuSeparator } from './ui'
import { clearAutosaved } from '../persistence/autosave'
import { savePerfLog } from '../core/perfLog'
import { cellLabel } from '../core/types'

export function HeaderBar() {
  const saveState = useEditorStore((state) => state.saveState)
  const theme = useEditorStore((state) => state.theme)
  useEditorStore((state) => state.rev)
  const store = useEditorStore.getState()
  const model = getModel()
  const active = model.selection.active
  const sheetName = model.sheet.name
  const cellRef = cellLabel(active.r, active.c)
  const [confirmClear, setConfirmClear] = useState(false)
  const xlsxInput = useRef<HTMLInputElement>(null)
  const csvInput = useRef<HTMLInputElement>(null)

  const stateLabel =
    saveState === 'saving'
      ? '保存中…'
      : saveState === 'error'
        ? '保存失败'
        : saveState === 'saved'
          ? '已自动保存'
          : '本地自动保存'

  const openXlsx = async (file: File) => {
    const buffer = await file.arrayBuffer()
    store.openXlsxBuffer(buffer, file.name)
  }

  const openCsv = (files: File[]) => {
    store.openCsvFiles(files)
  }

  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark">格</div>
        <div>
          <div className="brand-name">格子</div>
          <div className="brand-sub">GridSheet</div>
        </div>
      </div>

      <div className="topbar-main">
        <Dropdown
          variant="ghost"
          label="文件"
          icon={<FileSpreadsheet size={15} />}
          width={228}
        >
          <MenuItem icon={<FilePlus2 size={15} />} label="新建空白工作簿" onClick={() => store.newBlank()} />
          <MenuItem icon={<Sparkles size={15} />} label="载入示例工作簿" onClick={() => store.loadSample()} />
          <MenuSeparator />
          <MenuItem
            icon={<FolderOpen size={15} />}
            label="打开 xlsx…"
            onClick={() => xlsxInput.current?.click()}
          />
          <MenuItem
            icon={<FileText size={15} />}
            label="导入 CSV…"
            onClick={() => csvInput.current?.click()}
          />
          <MenuSeparator />
          <MenuItem icon={<Download size={15} />} label="导出 xlsx" onClick={() => store.exportXlsxFile()} />
          <MenuItem icon={<Download size={15} />} label="导出 CSV" onClick={() => store.exportCsvFile()} />
          <MenuSeparator />
          <MenuItem
            icon={<Gauge size={15} />}
            label="生成 20 万行压测数据"
            onClick={() => store.generateBenchmark()}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Save size={15} />}
            label="立即保存到本地"
            shortcut="Ctrl+S"
            onClick={() => store.saveNow()}
          />
          <MenuItem
            icon={<Trash2 size={15} />}
            label={confirmClear ? '再次点击确认清空存档' : '清空本地存档'}
            onClick={() => {
              if (!confirmClear) {
                setConfirmClear(true)
                setTimeout(() => setConfirmClear(false), 4000)
                return
              }
              void clearAutosaved()
              setConfirmClear(false)
              store.notify('本地存档已清理，刷新后回到示例数据')
            }}
          />
        </Dropdown>

        <span className="privacy-badge" title="所有计算与文件处理都在浏览器内完成">
          <FileSpreadsheet size={12} />
          {sheetName} · {cellRef}
        </span>
      </div>

      <div className="topbar-right">
        <span className="save-pill" data-state={saveState}>
          <span className="save-dot" />
          {stateLabel}
        </span>
        <button
          type="button"
          className="ghost-btn"
          title="导出性能日志：复现切表卡顿后点击，会下载 JSON 文件"
          onClick={() => {
            savePerfLog()
            store.notify('性能日志已导出，把下载的 JSON 文件发给开发者')
          }}
        >
          <Bug size={15} />
          <span className="ghost-btn-label">导出日志</span>
        </button>
        <button
          type="button"
          className="ghost-btn"
          title={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
          onClick={() => store.toggleTheme()}
        >
          {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
        </button>
      </div>

      <input
        ref={xlsxInput}
        type="file"
        accept=".xlsx,.xlsm,.xls"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void openXlsx(file)
          event.target.value = ''
        }}
      />
      <input
        ref={csvInput}
        type="file"
        accept=".csv,text/csv,text/plain"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          if (files.length) void openCsv(files)
          event.target.value = ''
        }}
      />
    </header>
  )
}
