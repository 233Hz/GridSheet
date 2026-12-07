export interface Command {
  label: string
  undo: () => void
  redo: () => void
  time: number
  coalesceKey?: string
}

/** 撤销 / 重做栈 */
export class History {
  private past: Command[] = []
  private future: Command[] = []
  private limit: number
  /** 任意文档级变化（含撤销/重做）时触发，用于自动保存 */
  onChange: (() => void) | null = null

  constructor(limit = 300) {
    this.limit = limit
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  get undoLabel(): string | null {
    return this.past.length ? this.past[this.past.length - 1].label : null
  }

  get redoLabel(): string | null {
    return this.future.length ? this.future[this.future.length - 1].label : null
  }

  /**
   * 记录一条已完成的操作。
   * coalesceKey 相同且间隔小于 800ms 时，视为连续输入，合并为一步。
   * 返回是否与上一步合并。
   */
  push(command: Omit<Command, 'time'>, coalesceKey?: string): boolean {
    const now = Date.now()
    this.future = []
    const last = this.past[this.past.length - 1]
    if (
      coalesceKey &&
      last &&
      last.coalesceKey === coalesceKey &&
      now - last.time < 800
    ) {
      last.redo = command.redo
      last.time = now
      return true
    }
    this.past.push({ ...command, time: now, coalesceKey })
    if (this.past.length > this.limit) this.past.shift()
    this.onChange?.()
    return false
  }

  undo(): Command | null {
    const cmd = this.past.pop()
    if (!cmd) return null
    cmd.undo()
    cmd.time = Date.now()
    this.future.push(cmd)
    this.onChange?.()
    return cmd
  }

  redo(): Command | null {
    const cmd = this.future.pop()
    if (!cmd) return null
    cmd.redo()
    cmd.time = Date.now()
    this.past.push(cmd)
    this.onChange?.()
    return cmd
  }

  clear(): void {
    this.past = []
    this.future = []
  }

  get undoDepth(): number {
    return this.past.length
  }

  get redoDepth(): number {
    return this.future.length
  }
}
