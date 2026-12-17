import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownAZ,
  ArrowUpAZ,
  Bold,
  Eraser,
  EyeOff,
  Filter,
  GitCompare,
  Grid3x3,
  Italic,
  ListChecks,
  Merge,
  MoveVertical,
  Paintbrush,
  Rows3,
  Search,
  Snowflake,
  Square,
  Strikethrough,
  Trash2,
  Underline,
  Undo2,
  Redo2,
  WrapText,
} from 'lucide-react'
import type { NumberFormatId } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'
import { Dropdown, MenuItem, MenuSeparator, ToolButton } from './ui'
import { LinkMenu } from './LinkMenu'
import { ColorMenu } from './ColorMenu'

const FONT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36]

const NUMBER_FORMATS: Array<{ value: NumberFormatId; label: string }> = [
  { value: 'general', label: '常规' },
  { value: 'number', label: '数值' },
  { value: 'integer', label: '整数' },
  { value: 'currency', label: '货币' },
  { value: 'percent', label: '百分比' },
  { value: 'date', label: '日期' },
  { value: 'datetime', label: '日期时间' },
  { value: 'time', label: '时间' },
  { value: 'scientific', label: '科学计数' },
  { value: 'text', label: '文本' },
]

export function Toolbar() {
  useEditorStore((state) => state.rev)
  useEditorStore((state) => state.activeSheetId)
  const painter = useEditorStore((state) => state.formatPainter)
  const ringLayoutDraft = useEditorStore((state) => state.ringLayoutDraft)
  const model = getModel()
  const store = useEditorStore.getState()
  const active = model.selection.active
  const style = model.styleOf(model.sheet, active.r, active.c)
  const canUndo = model.history.canUndo
  const canRedo = model.history.canRedo
  const align = style.hAlign

  return (
    <div className="toolbar" role="toolbar" aria-label="格式工具栏">
      <div className="tb-group">
        <ToolButton title="撤销 (Ctrl+Z)" disabled={!canUndo} onClick={() => store.undo()}>
          <Undo2 size={16} />
        </ToolButton>
        <ToolButton title="重做 (Ctrl+Y)" disabled={!canRedo} onClick={() => store.redo()}>
          <Redo2 size={16} />
        </ToolButton>
      </div>
      <div className="tb-divider" />
      <div className="tb-group">
        <select
          className="tb-select"
          style={{ width: 90 }}
          value={style.numFmt ?? 'general'}
          title="数字格式"
          onChange={(event) => {
            store.setNumberFormat(event.target.value as NumberFormatId)
            event.currentTarget.blur()
          }}
        >
          {NUMBER_FORMATS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <select
          className="tb-select"
          style={{ width: 62 }}
          value={style.fontSize ?? 13}
          title="字号"
          onChange={(event) => {
            store.setStylePatch({ fontSize: Number(event.target.value) }, '设置字号')
            event.currentTarget.blur()
          }}
        >
          {FONT_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </div>
      <div className="tb-divider" />
      <div className="tb-group">
        <ToolButton title="加粗 (Ctrl+B)" active={!!style.bold} onClick={() => store.toggleInline('bold')}>
          <Bold size={15} />
        </ToolButton>
        <ToolButton title="斜体 (Ctrl+I)" active={!!style.italic} onClick={() => store.toggleInline('italic')}>
          <Italic size={15} />
        </ToolButton>
        <ToolButton
          title="下划线 (Ctrl+U)"
          active={!!style.underline}
          onClick={() => store.toggleInline('underline')}
        >
          <Underline size={15} />
        </ToolButton>
        <ToolButton title="删除线" active={!!style.strike} onClick={() => store.toggleInline('strike')}>
          <Strikethrough size={15} />
        </ToolButton>
        <ColorMenu kind="text" color={style.color} onPick={store.setTextColor} />
        <ColorMenu kind="fill" color={style.bg} onPick={store.setFillColor} />
      </div>
      <div className="tb-divider" />
      <div className="tb-group">
        <Dropdown label="边框" icon={<Square size={14} />} width={188}>
          <MenuItem label="全部边框" onClick={() => store.applyBorder('all')} />
          <MenuItem label="外边框" onClick={() => store.applyBorder('outer')} />
          <MenuItem label="无边框" onClick={() => store.applyBorder('none')} />
          <MenuSeparator />
          <MenuItem label="上边框" onClick={() => store.applyBorder('top')} />
          <MenuItem label="下边框" onClick={() => store.applyBorder('bottom')} />
          <MenuItem label="左边框" onClick={() => store.applyBorder('left')} />
          <MenuItem label="右边框" onClick={() => store.applyBorder('right')} />
        </Dropdown>
        <ToolButton
          title="左对齐"
          active={align === 'left'}
          onClick={() => store.setStylePatch({ hAlign: 'left' }, '左对齐')}
        >
          <AlignLeft size={15} />
        </ToolButton>
        <ToolButton
          title="居中"
          active={align === 'center'}
          onClick={() => store.setStylePatch({ hAlign: 'center' }, '居中对齐')}
        >
          <AlignCenter size={15} />
        </ToolButton>
        <ToolButton
          title="右对齐"
          active={align === 'right'}
          onClick={() => store.setStylePatch({ hAlign: 'right' }, '右对齐')}
        >
          <AlignRight size={15} />
        </ToolButton>
        <Dropdown icon={<MoveVertical size={14} />} title="垂直对齐" width={160}>
          <MenuItem label="顶端对齐" onClick={() => store.setStylePatch({ vAlign: 'top' }, '顶端对齐')} />
          <MenuItem label="垂直居中" onClick={() => store.setStylePatch({ vAlign: 'middle' }, '垂直居中')} />
          <MenuItem label="底端对齐" onClick={() => store.setStylePatch({ vAlign: 'bottom' }, '底端对齐')} />
        </Dropdown>
        <ToolButton
          title="自动换行"
          active={!!style.wrap}
          onClick={() => store.setStylePatch({ wrap: !style.wrap }, style.wrap ? '取消换行' : '自动换行')}
        >
          <WrapText size={15} />
        </ToolButton>
      </div>
      <div className="tb-divider" />
      <div className="tb-group">
        <Dropdown label="合并" icon={<Merge size={14} />} width={170}>
          <MenuItem label="合并单元格" onClick={() => store.mergeCells()} />
          <MenuItem label="取消合并" onClick={() => store.unmergeCells()} />
        </Dropdown>
        <Dropdown label="插入" icon={<Rows3 size={14} />} width={186}>
          <MenuItem label="在上方插入行" onClick={() => store.insertRows('above')} />
          <MenuItem label="在下方插入行" onClick={() => store.insertRows('below')} />
          <MenuSeparator />
          <MenuItem label="在左侧插入列" onClick={() => store.insertCols('left')} />
          <MenuItem label="在右侧插入列" onClick={() => store.insertCols('right')} />
        </Dropdown>
        <Dropdown label="删除" icon={<Trash2 size={14} />} width={170}>
          <MenuItem label="删除选中行" onClick={() => store.deleteRows()} />
          <MenuItem label="删除选中列" onClick={() => store.deleteCols()} />
        </Dropdown>
        <Dropdown label="隐藏" icon={<EyeOff size={14} />} width={210}>
          <MenuItem label="隐藏选中行" onClick={() => store.hideRows()} />
          <MenuItem label="隐藏选中列" onClick={() => store.hideCols()} />
          <MenuSeparator />
          <MenuItem label="取消隐藏行" onClick={() => store.unhideRows()} />
          <MenuItem label="取消隐藏列" onClick={() => store.unhideCols()} />
        </Dropdown>
      </div>
      <div className="tb-divider" />
      <div className="tb-group">
        <Dropdown label="冻结" icon={<Snowflake size={14} />} width={200}>
          <MenuItem label="冻结至当前单元格" onClick={() => store.freezeAtActive()} />
          <MenuItem label="冻结首行" onClick={() => store.freezeFirstRow()} />
          <MenuSeparator />
          <MenuItem label="取消冻结" onClick={() => store.unfreeze()} />
        </Dropdown>
        <ToolButton title="升序排序" onClick={() => store.sortSelection(true)}>
          <ArrowUpAZ size={16} />
        </ToolButton>
        <ToolButton title="降序排序" onClick={() => store.sortSelection(false)}>
          <ArrowDownAZ size={16} />
        </ToolButton>
        <ToolButton
          title={model.sheet.filterRange ? '取消筛选' : '开启筛选'}
          active={Boolean(model.sheet.filterRange)}
          onClick={() => store.toggleFilter()}
        >
          <Filter size={15} />
        </ToolButton>
        <Dropdown label="校验" icon={<ListChecks size={14} />} width={210} title="校验唯一值 / 重复值 (Ctrl+Shift+D)">
          <MenuItem label="校验重复值（出现 ≥ 2 次）" onClick={() => store.openDupCheck('duplicate')} />
          <MenuItem label="校验唯一值（只出现 1 次）" onClick={() => store.openDupCheck('unique')} />
        </Dropdown>
        <ToolButton
          title="区域数据对比（Ctrl 拖选两块区域，或先选区域 A 再切表选区域 B）"
          onClick={() => store.compareSelections()}
        >
          <GitCompare size={16} />
        </ToolButton>
        <ToolButton
          title="环形方阵：先框选 N×N 个数据（如 36 个数字），点击后再框选 N×N 目标区域"
          active={Boolean(ringLayoutDraft)}
          onClick={() => store.toggleRingLayout()}
        >
          <Grid3x3 size={16} />
        </ToolButton>
        <LinkMenu />
      </div>
      <div className="tb-divider" />
      <div className="tb-group">
        <ToolButton title="查找替换 (Ctrl+F)" onClick={() => store.openFind()}>
          <Search size={15} />
        </ToolButton>
        <ToolButton
          title="格式刷：点击后拖选一个或多个目标单元格"
          active={Boolean(painter)}
          onClick={() => store.toggleFormatPainter()}
        >
          <Paintbrush size={15} />
        </ToolButton>
        <ToolButton title="清除格式" onClick={() => store.clearFormatting()}>
          <Eraser size={15} />
        </ToolButton>
      </div>
    </div>
  )
}
