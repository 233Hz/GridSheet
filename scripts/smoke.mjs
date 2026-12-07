/**
 * 浏览器冒烟测试。
 *
 * 用法：
 *   pnpm dev
 *   node scripts/smoke.mjs
 *   BROWSER_PATH="C:/Program Files/Google/Chrome/Application/chrome.exe" node scripts/smoke.mjs
 *
 * 依赖 playwright-core（不会下载浏览器，直接使用本机 Chrome / Edge）。
 */
import { chromium } from 'playwright-core'
import fs from 'node:fs'

const url = process.env.URL ?? 'http://localhost:5173'
const executablePath = process.env.BROWSER_PATH
const screenshot = process.env.SMOKE_SHOT

const browser = await chromium.launch(
  executablePath
    ? { executablePath, headless: true }
    : { channel: 'msedge', headless: true },
)

try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  })
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console: ' + message.text())
  })
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message))

  await page.goto(url, { waitUntil: 'load' })
  await page.waitForSelector('canvas.grid-canvas')
  await page.waitForTimeout(1500)

  const info = await page.evaluate(() => {
    const model = window.__gridsheet.model
    return {
      sheets: model.workbook.sheets.map((sheet) => sheet.name),
      formula: model.displayText(model.sheet, 2, 4),
      title: model.sheet.get(0, 0)?.v,
    }
  })
  if (!info.sheets.length || !info.formula.includes('312')) {
    throw new Error('示例工作簿或公式引擎未正常加载：' + JSON.stringify(info))
  }

  const point = await page.evaluate(() => {
    const renderer = window.__gridsheet.getRenderer()
    const rect = renderer.cellRect(9, 3)
    const box = renderer.canvas.getBoundingClientRect()
    return { x: box.left + rect.x + rect.w / 2, y: box.top + rect.y + rect.h / 2 }
  })

  await page.mouse.click(point.x, point.y)
  await page.keyboard.type('42')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  const typed = await page.evaluate(() => window.__gridsheet.model.sheet.get(9, 3)?.v)
  if (typed !== 42) throw new Error('单元格输入失败，实际值：' + typed)

  await page.keyboard.press('Control+z')
  await page.waitForTimeout(200)
  const undone = await page.evaluate(() => window.__gridsheet.model.sheet.get(9, 3)?.v)
  if (undone === 42) throw new Error('撤销未生效')

  await page.mouse.click(point.x, point.y)
  await page.keyboard.type('=1+2')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  const formula = await page.evaluate(() => {
    const model = window.__gridsheet.model
    return { cell: model.sheet.get(9, 3), text: model.displayText(model.sheet, 9, 3) }
  })
  if (formula.cell?.f !== '1+2' || formula.text !== '3') {
    throw new Error('公式计算失败：' + JSON.stringify(formula))
  }

  // 缩放应围绕视口中心，避免视图跳动
  const zoomCheck = await page.evaluate(async () => {
    const renderer = window.__gridsheet.getRenderer()
    const centerX = (52 + renderer.width) / 2
    const centerY = (30 + renderer.height) / 2
    const before = {
      c: renderer.colAt(centerX),
      r: renderer.rowAt(centerY),
      x: renderer.colX(renderer.colAt(centerX) ?? 0),
      y: renderer.rowY(renderer.rowAt(centerY) ?? 0),
    }
    window.__gridsheet.store.getState().setZoom(1.5)
    const after = {
      zoom: renderer.zoom,
      c: renderer.colAt(centerX),
      r: renderer.rowAt(centerY),
      x: renderer.colX(renderer.colAt(centerX) ?? 0),
      y: renderer.rowY(renderer.rowAt(centerY) ?? 0),
    }
    window.__gridsheet.store.getState().setZoom(1)
    return { before, after }
  })
  if (zoomCheck.after.zoom !== 1.5) throw new Error('缩放未生效')
  if (Math.abs(zoomCheck.after.x - zoomCheck.before.x) > 2) {
    throw new Error('缩放导致视图横向跳动：' + JSON.stringify(zoomCheck))
  }

  // 查找：命中 B5「显示器」，且不应把视图滚到左上角
  await page.keyboard.press('Control+f')
  await page.locator('.find-input').first().fill('显示器')
  await page.waitForTimeout(400)
  const findCheck = await page.evaluate(() => ({
    active: window.__gridsheet.model.selection.active,
    matches: window.__gridsheet.store.getState().find.matches.length,
    scroll: [window.__gridsheet.getRenderer().scrollX, window.__gridsheet.getRenderer().scrollY],
  }))
  if (findCheck.active.r !== 4 || findCheck.active.c !== 1 || findCheck.matches < 1) {
    throw new Error('查找定位失败：' + JSON.stringify(findCheck))
  }
  await page.keyboard.press('Escape')

  // 导出 xlsx：覆盖动态加载的 SheetJS / 样式写入器
  const downloadPromise = page.waitForEvent('download')
  await page.locator('.ghost-btn', { hasText: '文件' }).click()
  await page.getByRole('button', { name: '导出 xlsx' }).click()
  const download = await downloadPromise
  const downloaded = await download.path()
  if (!downloaded || fs.statSync(downloaded).size < 1000) {
    throw new Error('xlsx 导出失败')
  }

  if (errors.length) throw new Error('页面错误：\n' + errors.join('\n'))
  if (screenshot) {
    fs.mkdirSync('shots', { recursive: true })
    await page.screenshot({ path: screenshot })
  }
  console.log('✓ smoke test passed', JSON.stringify(info))
} finally {
  await browser.close()
}
