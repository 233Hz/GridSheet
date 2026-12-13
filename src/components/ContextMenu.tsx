import {
  ArrowDownAZ,
  ArrowUpAZ,
  ClipboardPaste,
  Columns3,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  Filter,
  GitCompare,
  ListChecks,
  Merge,
  Rows3,
  Scissors,
  Trash2,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { getModel, useEditorStore } from '../store/editorStore'

interface ItemProps {
  icon: ReactNode
  label: string
  shortcut?: string
  onClick: () => void
  danger?: boolean
}

function Item({ icon, label, shortcut, onClick }: ItemProps) {
  return (
    <button type="button" className="context-item" onClick={onClick}>
      <span className="ctx-icon">{icon}</span>
      <span>{label}</span>
      {shortcut ? <span className="context-shortcut">{shortcut}</span> : null}
    </button>
  )
}

export function ContextMenu() {
  const menu = useEditorStore((state) => state.contextMenu)
  const store = useEditorStore.getState()
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  // 按实际渲染尺寸夹取位置，避免菜单过长时底部条目落到视口外
  useLayoutEffect(() => {
    if (!menu) {
      setPosition(null)
      return
    }
    const el = menuRef.current
    const width = el?.offsetWidth ?? 236
    const height = el?.offsetHeight ?? 0
    setPosition({
      left: Math.max(8, Math.min(menu.x, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - height - 8)),
    })
  }, [menu])

  if (!menu) return null

  const run = (action: () => void) => () => {
    store.closeContextMenu()
    action()
  }

  const paste = async () => {
    store.closeContextMenu()
    try {
      const text = await navigator.clipboard.readText()
      store.pasteFromText(text)
    } catch {
      store.notify('浏览器不允许读取剪贴板，请使用 Ctrl+V')
    }
  }

  return (
    <div
      ref={menuRef}
      className="context-menu"
      style={position ?? { left: 8, top: 8, visibility: 'hidden' }}
      role="menu"
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <Item icon={<Scissors size={14} />} label="剪切" shortcut="Ctrl+X" onClick={run(() => store.copySelection(true))} />
      <Item icon={<Copy size={14} />} label="复制" shortcut="Ctrl+C" onClick={run(() => store.copySelection(false))} />
      <Item icon={<ClipboardPaste size={14} />} label="粘贴" shortcut="Ctrl+V" onClick={() => void paste()} />
      <div className="context-sep" />
      <Item icon={<Rows3 size={14} />} label="在上方插入行" onClick={run(() => store.insertRows('above'))} />
      <Item icon={<Rows3 size={14} />} label="在下方插入行" onClick={run(() => store.insertRows('below'))} />
      <Item icon={<Columns3 size={14} />} label="在左侧插入列" onClick={run(() => store.insertCols('left'))} />
      <Item icon={<Columns3 size={14} />} label="在右侧插入列" onClick={run(() => store.insertCols('right'))} />
      <div className="context-sep" />
      <Item icon={<Trash2 size={14} />} label="删除行" onClick={run(() => store.deleteRows())} />
      <Item icon={<Trash2 size={14} />} label="删除列" onClick={run(() => store.deleteCols())} />
      <div className="context-sep" />
      <Item icon={<EyeOff size={14} />} label="隐藏选中行" onClick={run(() => store.hideRows())} />
      <Item icon={<EyeOff size={14} />} label="隐藏选中列" onClick={run(() => store.hideCols())} />
      <Item icon={<Eye size={14} />} label="取消隐藏行" onClick={run(() => store.unhideRows())} />
      <Item icon={<Eye size={14} />} label="取消隐藏列" onClick={run(() => store.unhideCols())} />
      <div className="context-sep" />
      <Item icon={<Eraser size={14} />} label="清除内容" shortcut="Delete" onClick={run(() => store.clearSelection(false))} />
      <Item icon={<Eraser size={14} />} label="清除格式" onClick={run(() => store.clearFormatting())} />
      <div className="context-sep" />
      <Item icon={<Merge size={14} />} label="合并单元格" onClick={run(() => store.mergeCells())} />
      <Item icon={<Merge size={14} />} label="取消合并" onClick={run(() => store.unmergeCells())} />
      <div className="context-sep" />
      <Item icon={<ArrowUpAZ size={14} />} label="升序排序" onClick={run(() => store.sortSelection(true))} />
      <Item icon={<ArrowDownAZ size={14} />} label="降序排序" onClick={run(() => store.sortSelection(false))} />
      <div className="context-sep" />
      <Item
        icon={<Filter size={14} />}
        label={getModel().sheet.filterRange ? '取消筛选' : '开启筛选'}
        onClick={run(() => store.toggleFilter())}
      />
      <Item
        icon={<GitCompare size={14} />}
        label="区域对比（两块区域或跨表对比）"
        onClick={run(() => store.compareSelections())}
      />
      <Item
        icon={<ListChecks size={14} />}
        label="校验重复值 / 唯一值"
        onClick={run(() => store.openDupCheck())}
      />
    </div>
  )
}
