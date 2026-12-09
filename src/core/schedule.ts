/**
 * 让出主线程的调度器。
 *
 * 浏览器里优先用 MessageChannel（不受 setTimeout 的 4ms 最小间隔影响），
 * 其它环境（Node 测试、无 MessageChannel）退回 setTimeout。
 */
export function createMainThreadYielder(): () => Promise<void> {
  if (typeof window === 'undefined' || typeof MessageChannel === 'undefined') {
    return () => new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  const channel = new MessageChannel()
  const queue: Array<() => void> = []
  channel.port1.onmessage = () => {
    const next = queue.shift()
    if (next) next()
  }
  return () =>
    new Promise<void>((resolve) => {
      queue.push(resolve)
      channel.port2.postMessage(0)
    })
}
