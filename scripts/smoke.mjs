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

  // 缩放应保持左上角内容不跑出视口
  const zoomCheck = await page.evaluate(async () => {
    const renderer = window.__gridsheet.getRenderer()
    const anchor = () => {
      const left = 52 + renderer.freezeWidth + 1
      const top = 30 + renderer.freezeHeight + 1
      return { c: renderer.colAt(left), r: renderer.rowAt(top), scrollX: renderer.scrollX, scrollY: renderer.scrollY }
    }
    const before = anchor()
    window.__gridsheet.store.getState().setZoom(1.5)
    const after = { ...anchor(), zoom: renderer.zoom }
    window.__gridsheet.store.getState().setZoom(1)
    return { before, after }
  })
  if (zoomCheck.after.zoom !== 1.5) throw new Error('缩放未生效')
  if (zoomCheck.after.c !== zoomCheck.before.c || zoomCheck.after.r !== zoomCheck.before.r) {
    throw new Error('缩放后起始单元格改变：' + JSON.stringify(zoomCheck))
  }
  if (zoomCheck.before.scrollX === 0 && zoomCheck.after.scrollX !== 0) {
    throw new Error('缩放让起始视图横向跳动：' + JSON.stringify(zoomCheck))
  }
  if (zoomCheck.before.scrollY === 0 && zoomCheck.after.scrollY !== 0) {
    throw new Error('缩放让起始视图纵向跳动：' + JSON.stringify(zoomCheck))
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

  // 重新导入导出的多表文件：应弹出工作表选择，只导入第一张
  await page.locator('input[type=file]').first().setInputFiles(downloaded)
  await page.waitForSelector('.import-dialog')
  const boxes = page.locator('.import-dialog input[type=checkbox]')
  if ((await boxes.count()) !== info.sheets.length) {
    throw new Error('导入工作表数量与文件不符')
  }
  for (let i = 1; i < info.sheets.length; i++) await boxes.nth(i).uncheck()
  await page.getByRole('button', { name: '导入所选工作表' }).click()
  await page.waitForTimeout(600)
  const importedSheets = await page.evaluate(() =>
    window.__gridsheet.model.workbook.sheets.map((sheet) => sheet.name),
  )
  if (importedSheets.length !== 1 || importedSheets[0] !== info.sheets[0]) {
    throw new Error('按表导入失败：' + JSON.stringify(importedSheets))
  }

  // 追加导入：重名工作表自动加后缀，原有数据保留
  await page.locator('input[type=file]').first().setInputFiles(downloaded)
  await page.waitForSelector('.import-dialog')
  await page.getByRole('button', { name: '追加工作表', exact: true }).click()
  await page.locator('.import-dialog input[type=checkbox]').nth(1).uncheck()
  await page.getByRole('button', { name: '追加所选工作表' }).click()
  await page.waitForTimeout(600)
  const appended = await page.evaluate(() => ({
    sheets: window.__gridsheet.model.workbook.sheets.map((sheet) => sheet.name),
    title: window.__gridsheet.model.workbook.sheets[0].get(0, 0)?.v,
  }))
  if (appended.sheets.length !== 2 || appended.sheets[1] !== info.sheets[0] + ' (2)') {
    throw new Error('追加工作表失败：' + JSON.stringify(appended))
  }
  if (appended.title !== info.title) throw new Error('追加后原工作表数据丢失')

  // 关联字段：Alt+点击跳转，Alt+← 返回
  const linked = await page.evaluate(() => {
    const model = window.__gridsheet.model
    const [a, b] = model.workbook.sheets
    model.addLink(
      { sheetId: a.id, col: 0, r1: 1, r2: 7 },
      { sheetId: b.id, col: 0, r1: 1, r2: 7 },
    )
    return { a: a.name, b: b.name, links: model.workbook.links.length }
  })
  if (linked.links !== 1) throw new Error('关联创建失败')
  await page.locator('.sheet-tab').first().click()
  await page.waitForTimeout(300)
  const linkPoint = await page.evaluate(() => {
    const renderer = window.__gridsheet.getRenderer()
    const rect = renderer.cellRect(3, 0)
    const box = renderer.canvas.getBoundingClientRect()
    return { x: box.left + rect.x + rect.w / 2, y: box.top + rect.y + rect.h / 2 }
  })
  await page.keyboard.down('Alt')
  await page.mouse.click(linkPoint.x, linkPoint.y)
  await page.keyboard.up('Alt')
  await page.waitForTimeout(400)
  const jumped = await page.evaluate(() => ({
    active: window.__gridsheet.model.sheet.name,
    history: window.__gridsheet.store.getState().linkHistory.length,
  }))
  if (jumped.active !== linked.b || jumped.history !== 1) {
    throw new Error('Alt+点击跳转失败：' + JSON.stringify(jumped))
  }
  await page.keyboard.press('Alt+ArrowLeft')
  await page.waitForTimeout(300)
  const jumpedBack = await page.evaluate(() => window.__gridsheet.model.sheet.name)
  if (jumpedBack !== linked.a) throw new Error('Alt+← 返回失败：' + jumpedBack)

  // 宽列超出视口时，上下键不应带动横向滚动（回归：B 列很宽时每按一次方向键视图横跳）
  const wideCol = await page.evaluate(() => {
    const { model, store, getRenderer } = window.__gridsheet
    const renderer = getRenderer()
    const prev = {
      width: model.sheet.colAxis.size(1),
      active: { ...model.selection.active },
      scrollX: renderer.scrollX,
      scrollY: renderer.scrollY,
    }
    model.setColWidth(1, 2400)
    renderer.scrollToCell(300, 1)
    store.getState().selectCell(300, 1)
    return { ...prev, wideScrollX: renderer.scrollX }
  })
  const wideXs = []
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press(i < 4 ? 'ArrowDown' : 'ArrowUp')
    await page.waitForTimeout(60)
    wideXs.push(await page.evaluate(() => Math.round(window.__gridsheet.getRenderer().scrollX)))
  }
  const wideActive = await page.evaluate(() => window.__gridsheet.model.selection.active.r)
  if (wideActive === 300) throw new Error('方向键未移动选区')
  if (new Set(wideXs).size !== 1 || wideXs[0] !== Math.round(wideCol.wideScrollX)) {
    throw new Error('宽列下上下键带动横向滚动：' + JSON.stringify(wideXs))
  }
  await page.evaluate((prev) => {
    const { model, store, getRenderer } = window.__gridsheet
    model.setColWidth(1, prev.width)
    store.getState().selectCell(prev.active.r, prev.active.c)
    getRenderer().setScroll(prev.scrollX, prev.scrollY)
  }, wideCol)

  if (errors.length) throw new Error('页面错误：\n' + errors.join('\n'))
  if (screenshot) {
    fs.mkdirSync('shots', { recursive: true })
    await page.screenshot({ path: screenshot })
  }
  console.log('✓ smoke test passed', JSON.stringify(info))
} finally {
  await browser.close()
}
