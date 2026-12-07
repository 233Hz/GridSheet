import { Link2, Trash2, Undo2 } from 'lucide-react'
import { colLabel } from '../core/types'
import type { LinkSide } from '../core/types'
import { getModel, useEditorStore } from '../store/editorStore'
import { Dropdown, MenuItem, MenuSeparator, MenuTitle } from './ui'

function sideLabel(side: LinkSide): string {
  const model = getModel()
  const sheet = model.getSheet(side.sheetId)
  return `${sheet?.name ?? '已删除'}!${colLabel(side.col)}${side.r1 + 1}:${side.r2 + 1}`
}

export function LinkMenu() {
  const draft = useEditorStore((state) => state.linkDraft)
  const history = useEditorStore((state) => state.linkHistory)
  useEditorStore((state) => state.rev)
  const store = useEditorStore.getState()
  const links = getModel().workbook.links

  return (
    <Dropdown
      label="关联"
      icon={<Link2 size={14} />}
      width={360}
      title="关联字段：框选一列后建立关联，Alt+点击字段跳转"
    >
      <MenuItem
        icon={<Link2 size={14} />}
        label={draft ? '取消当前关联设置' : '用当前选区设置关联'}
        onClick={() => (draft ? store.cancelLink() : store.beginLink())}
      />
      <MenuItem
        icon={<Undo2 size={14} />}
        label="返回上一跳"
        shortcut="Alt+←"
        disabled={!history.length}
        onClick={() => store.navigateLinkBack()}
      />
      {links.length ? (
        <>
          <MenuSeparator />
          <MenuTitle>已有关联</MenuTitle>
          {links.map((link) => (
            <div className="link-menu-row" key={link.id}>
              <span className="link-menu-label" title={sideLabel(link.a)}>
                {sideLabel(link.a)}
              </span>
              <span className="link-menu-arrow">↔</span>
              <span className="link-menu-label" title={sideLabel(link.b)}>
                {sideLabel(link.b)}
              </span>
              <button
                type="button"
                className="link-menu-del"
                title="删除该关联"
                onClick={(event) => {
                  event.stopPropagation()
                  store.removeLink(link.id)
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </>
      ) : null}
    </Dropdown>
  )
}
