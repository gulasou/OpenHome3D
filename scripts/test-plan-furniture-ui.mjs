// Real file picker and 2D editor, with every AI route intercepted before navigation.
import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const fixture = JSON.parse(await readFile(new URL('./fixtures/plan-precision.json', import.meta.url), 'utf8'))
fixture.levels.push({ id: 'L3', name: '三层', elevation: 6, height: 2.8 })
fixture.spaces.push({ ...fixture.spaces[2], id: 'upper', levelId: 'L3', name: '三层空房' })
fixture.furniture.push({ ...fixture.furniture[0], id: 'unmatched', type: 'unknown', label: '未匹配家具' })
const output = process.env.SHOT_DIR || '.local/plan-furniture-ui'
await mkdir(output, { recursive: true })
const browser = await launchBrowser()
const editor = '.plan-furniture-editor'
const trace = `${editor} svg[data-plan-trace]`
const respond = (request, body) => request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
async function click(page, text, root = 'dialog[open]') {
  const handle = await page.evaluateHandle(({ text, root }) => [...document.querySelectorAll(`${root} button`)].find(button => button.textContent.includes(text)), { text, root })
  assert.ok(handle.asElement(), `button ${text}`)
  await handle.asElement().click()
  await handle.dispose()
}
async function number(page, label, value) {
  const handle = await page.evaluateHandle(label => [...document.querySelectorAll('.plan-furniture-properties .row')].find(row => row.querySelector('.row-label')?.textContent === label)?.querySelector('input'), label)
  const input = handle.asElement()
  assert.ok(input, label)
  await input.click({ clickCount: 3 }); await input.press('Backspace'); await input.type(String(value)); await input.press('Enter')
  await handle.dispose()
}
async function screen(page, x, y) {
  await page.$eval(trace, node => node.scrollIntoView({ block: 'center' }))
  return page.$eval(trace, (node, [x, y]) => {
    const point = new DOMPoint(x, y).matrixTransform(node.getScreenCTM())
    return { x: point.x, y: point.y }
  }, [x, y])
}
async function snapshot(page) {
  return page.$$eval(`${trace} [data-furniture-id]`, nodes => nodes.map(node => ({ id: node.dataset.furnitureId, points: node.querySelector('polygon').getAttribute('points') })))
}
async function dragFromLibrary(page, viewport, x, y, cancel = false) {
  await page.$eval('.plan-furniture-workspace', node => node.scrollIntoView({ block: 'center' }))
  await page.$eval('.plan-furniture-models .card[title="Sofa"] .plan-furniture-preview', node => node.scrollIntoView({ block: 'nearest' }))
  const { start, end } = await page.evaluate(({ x, y }) => {
    const card = document.querySelector('.plan-furniture-models .card[title="Sofa"] .plan-furniture-preview').getBoundingClientRect()
    const canvas = document.querySelector('.plan-furniture-canvas')
    const footer = document.querySelector('.plan-dialog-actions').getBoundingClientRect()
    const target = x === null ? { x: footer.x + footer.width / 2, y: footer.y + footer.height / 2 } : new DOMPoint(x, y).matrixTransform(canvas.getScreenCTM())
    return { start: { x: card.x + card.width / 2, y: card.y + card.height / 2 }, end: { x: target.x, y: target.y } }
  }, { x, y })
  assert.ok(start.y > 0 && start.y < viewport.height && end.y > 0 && end.y < viewport.height, 'library and drop target simultaneously visible')
  if (viewport.hasTouch) {
    const client = await page.createCDPSession()
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] })
    await page.waitForSelector(x === null ? '.plan-furniture-drag-ghost' : '.plan-furniture-drop')
    await client.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
    await client.detach()
  } else {
    await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(end.x, end.y, { steps: 5 })
    await page.waitForSelector(x === null ? '.plan-furniture-drag-ghost' : '.plan-furniture-drop')
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await page.waitForSelector('.plan-furniture-drop', { hidden: true })
}
try {
  for (const viewport of [{ width: 1500, height: 1000 }, { width: 390, height: 844, isMobile: true, hasTouch: true }, { width: 844, height: 390, isMobile: true, hasTouch: true }]) {
    const context = await browser.createBrowserContext(), page = await context.newPage()
    await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
    let pending, requests = 0
    const errors = await preparePage(page, (request, path) => {
      if (path === '/api/ai/status') return respond(request, { ok: true, codex: { available: true }, busy: false })
      if (path === '/api/ai/understand') { requests++; pending = request; return }
      return respond(request, { ok: false, error: 'Unexpected AI call' })
    })
    try {
      await page.goto(appUrl(), { waitUntil: 'networkidle0' })
      await page.waitForFunction(() => !!window.__store && !!window.__three?.get().controls)
      await page.waitForSelector('.loading-veil', { hidden: true })
      await page.evaluate(async () => {
        const { allModels } = await import('/src/models/registry.ts')
        const { set } = await import('/node_modules/idb-keyval/dist/index.js')
        const model = allModels().find(model => model.kind === 'glb' && model.type === 'SEATING')
        const blob = await (await fetch(model.file)).blob()
        const upload = { ...model, id: 'upload:draft-chair', kind: 'upload', brand: 'MY UPLOADS', name: 'Draft uploaded chair' }
        delete upload.file
        await set('model:upload:draft-chair', blob)
        window.__store.getState().addUpload(upload)
        await set('model:upload:unknown', blob)
        window.__store.getState().addUpload({ ...upload, id: 'upload:unknown', name: 'Mystery item', type: 'OTHER' })
      })
      if (await page.$('.sidebar.collapsed')) await page.click('.edge-toggle')
      await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().width >= parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) - 1)
      await click(page, '整宅 Home', '.sidebar')
      await page.evaluate(() => window.__store.getState().setProjection('perspective'))
      const before = await page.evaluate(() => window.__store.getState().exportProject())
      async function openDraft() {
        if (await page.$('.sidebar.collapsed')) await page.click('.edge-toggle')
        await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().width >= parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) - 1)
        await click(page, '整宅 Home', '.sidebar')
        const file = await page.waitForSelector('.sidebar input[type=file][accept="image/png,image/jpeg"]')
        await file.uploadFile(fileURLToPath(new URL('./fixtures/plan-synthetic.png', import.meta.url)))
        await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('Recognizing'))
        for (let i = 0; i < 200 && !pending; i++) await new Promise(resolve => setTimeout(resolve, 25))
        assert.ok(pending)
        await respond(pending, { ok: true, plan: fixture }); pending = undefined
        await clickAfterReview()
      }
      async function clickAfterReview() {
        await page.waitForSelector('dialog.plan-dialog-review[open]')
        await click(page, '编辑家具')
        await page.waitForSelector(editor)
      }
      await openDraft()
      assert.equal((await snapshot(page)).length, 2, 'matched furniture only; no fallback')
      assert.ok(await page.$eval('dialog[open]', node => node.textContent.includes('未匹配家具')))
      assert.ok(await page.$('.plan-furniture-models .card[title="Draft uploaded chair"]'), 'existing uploads are available')
      assert.ok(await page.$('.plan-furniture-models .card[title="Mystery item"] [data-plan-symbol="generic"]'))
      assert.ok(await page.$eval('.plan-furniture-models .card[title="Mystery item"]', node => node.textContent.includes('通用图例')))
      assert.equal(await page.$$eval('.plan-furniture-models img,.plan-furniture-models canvas', nodes => nodes.length), 0, 'library uses vector plan symbols')
      await page.$eval('.plan-furniture-models', node => node.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: join(output, `library-${viewport.width}.png`) })
      await page.select('select[aria-label="2D 家具分类"]', 'BEDS')
      assert.equal(await page.$('.plan-furniture-models .card[title="Sofa"]'), null, 'category filter')
      await page.select('select[aria-label="2D 家具分类"]', 'ALL')
      await page.select('select[aria-label="家具楼层"]', 'L3')
      assert.equal((await snapshot(page)).length, 0, 'floor filtering')
      await page.select('select[aria-label="家具楼层"]', 'L2')
      await page.select('select[aria-label="家具房间"]', 'bed2')
      await page.click('.plan-furniture-models .card[title="Mystery item"]')
      const genericAt = await screen(page, 600, 550)
      await page.mouse.click(genericAt.x, genericAt.y)
      const genericId = (await snapshot(page)).at(-1).id
      assert.ok(await page.$eval(`${trace} [data-furniture-id="${genericId}"]`, node => node.textContent.includes('通用图例')))
      await page.select('select[aria-label="已摆家具"]', genericId)
      await click(page, '删除家具')
      await page.type('input[aria-label="搜索 2D 家具"]', 'Sofa')
      const librarySymbol = await page.$eval('.plan-furniture-models .card[title="Sofa"] [data-plan-symbol]', node => node.innerHTML)
      const beforeDrop = await snapshot(page)
      await dragFromLibrary(page, viewport, 600, 550, true)
      assert.deepEqual(await snapshot(page), beforeDrop, 'cancelled library drag does not change draft or close review')
      await dragFromLibrary(page, viewport, null, null)
      assert.deepEqual(await snapshot(page), beforeDrop, 'dropping outside plan neither adds furniture nor activates footer buttons')
      await dragFromLibrary(page, viewport, 20, 20)
      assert.deepEqual(await snapshot(page), beforeDrop, 'illegal library drop does not add furniture')
      assert.ok(await page.$(`${editor} [role=alert]`))
      await click(page, '放大 +')
      await dragFromLibrary(page, viewport, 600, 550)
      assert.equal((await snapshot(page)).length, 3)
      const dropped = await snapshot(page)
      await click(page, '撤销 Undo')
      assert.deepEqual(await snapshot(page), beforeDrop, 'library drop is one undo step')
      await click(page, '重做 Redo')
      assert.deepEqual(await snapshot(page), dropped)
      await click(page, '全图 Fit')
      await click(page, '选择 / 移动')
      const added = (await snapshot(page)).at(-1).id
      assert.equal(await page.$eval(`${trace} [data-furniture-id="${added}"] [data-plan-symbol]`, node => node.innerHTML), librarySymbol, 'card and placed furniture share identical artwork')
      await page.select('select[aria-label="已摆家具"]', added)
      await number(page, '宽度 Width', 2)
      await number(page, '等比缩放 Scale', .8)
      await click(page, '旋转 90°')
      await number(page, '角度 Angle', 30)
      const alignment = await page.$eval(`${trace} [data-furniture-id="${added}"]`, node => {
        const symbol = node.querySelector('[data-plan-symbol]'), root = node.closest('[data-plan-trace]')
        const transform = root.getScreenCTM().inverse().multiply(symbol.getScreenCTM())
        const corners = [[0, 0], [100, 0], [100, 100], [0, 100]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(transform))
        const footprint = node.querySelector('polygon').points
        return corners.every((point, i) => Math.hypot(point.x - footprint[i].x, point.y - footprint[i].y) < .001)
      })
      assert.ok(alignment, 'rotated/resized artwork viewport exactly matches collision footprint')
      const sized = await snapshot(page)
      await click(page, '放大 +')
      const start = await screen(page, 600, 550), end = await screen(page, 620, 550)
      if (viewport.hasTouch) {
        const client = await page.createCDPSession()
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] })
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await client.detach()
      } else {
        await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(end.x, end.y, { steps: 4 }); await page.mouse.up()
      }
      assert.notDeepEqual(await snapshot(page), sized, 'drag under zoom changes draft')
      const dragged = await snapshot(page)
      await click(page, '撤销 Undo')
      assert.deepEqual(await snapshot(page), sized, 'one gesture is one undo')
      await click(page, '重做 Redo')
      assert.deepEqual(await snapshot(page), dragged)
      await page.select('select[aria-label="已摆家具"]', added)
      await number(page, '位置 X', 999)
      assert.ok(await page.$(`${editor} [role=alert]`))
      assert.deepEqual(await snapshot(page), dragged, 'invalid pose retained')
      await click(page, '平移图纸')
      const viewBefore = await page.$eval(trace, node => node.getAttribute('viewBox'))
      const panStart = await screen(page, 600, 500)
      await page.mouse.move(panStart.x, panStart.y); await page.mouse.down(); await page.mouse.move(panStart.x + 25, panStart.y + 15); await page.mouse.up()
      assert.notEqual(await page.$eval(trace, node => node.getAttribute('viewBox')), viewBefore)
      assert.deepEqual(await snapshot(page), dragged, 'pan does not edit furniture')
      await click(page, '全图 Fit')
      await click(page, '选择 / 移动')
      await page.select('select[aria-label="已摆家具"]', 'living:recognized:chair-drawing')
      await click(page, '删除家具')
      assert.equal((await snapshot(page)).length, 2)
      await click(page, '撤销 Undo'); assert.equal((await snapshot(page)).length, 3)
      await click(page, '重做 Redo'); assert.equal((await snapshot(page)).length, 2)
      assert.equal(await page.evaluate(() => window.__store.getState().exportProject()), before, 'all editing stays in draft')
      const layout = await page.$eval('dialog[open]', dialog => {
        const footer = dialog.querySelector('.plan-dialog-actions').getBoundingClientRect()
        return { overflow: dialog.scrollWidth > dialog.clientWidth, footer: footer.bottom <= innerHeight && footer.top >= 0,
          smallControls: [...dialog.querySelectorAll('.plan-furniture-editor button')].filter(button => button.getBoundingClientRect().height < 43.9).map(button => [button.textContent, button.getBoundingClientRect().height]) }
      })
      assert.deepEqual(layout, { overflow: false, footer: true, smallControls: [] })
      await page.$eval(trace, node => node.scrollIntoView({ block: 'center' }))
      await page.screenshot({ path: join(output, `editor-${viewport.width}.png`) })
      const expected = await snapshot(page)
      await click(page, '生成 3D')
      await page.waitForSelector('dialog[open]', { hidden: true })
      await page.waitForFunction(() => {
        const s = window.__store.getState(), { camera, controls } = window.__three.get()
        const dx = camera.position.x - controls.target.x, dz = camera.position.z - controls.target.z
        return s.planTab === 'room' && s.projection === 'isometric' && camera.isOrthographicCamera && Math.hypot(dx, dz) > 1
      })
      if (viewport.hasTouch) assert.ok(await page.$('.sidebar.collapsed'), 'mobile generated scene is not covered by the drawer')
      const actual = await page.evaluate(() => window.__store.getState().furniture)
      assert.deepEqual(actual.map(item => item.id), expected.map(item => item.id))
      const sofa = actual.find(item => item.id === added)
      assert.equal(sofa.modelId, 'builtin:sofa'); assert.equal(sofa.params.Width, 2); assert.equal(sofa.scale, .8)
      assert.ok(Math.abs(sofa.rotationY - Math.PI / 6) < 1e-8)
      assert.ok(Math.abs(sofa.position[0] - .2) < (viewport.hasTouch ? .04 : 1e-6) && Math.abs(sofa.position[1]) < (viewport.hasTouch ? .04 : 1e-6), `screen drag converts to room-local metres (touch coordinates may round to a screen pixel): ${JSON.stringify(sofa.position)}`)
      assert.equal(sofa.source, 'manual')
      assert.ok(actual.every(item => item.roomId !== 'living' && item.roomId !== 'upper'))
      const outlines = await page.evaluate(async () => {
        const { footprintOf, getModel } = await import('/src/models/registry.ts')
        const { footprintPolygon } = await import('/src/gen/architectureGeometry.ts')
        const s = window.__store.getState()
        return s.furniture.map(item => {
          const room = s.home.rooms.find(room => room.id === item.roomId)
          const [width, depth] = footprintOf(getModel(item.modelId), item.params, item.scale)
          return footprintPolygon([room.rect.x + item.position[0], room.rect.z + item.position[1]], width, depth, item.rotationY)
            .map(([x, z]) => `${x / s.home.architecture.source.scale},${z / s.home.architecture.source.scale}`).join(' ')
        })
      })
      assert.deepEqual(outlines, expected.map(item => item.points), '2D polygons exactly match committed 3D footprint and pose')
      const committed = await page.evaluate(() => window.__store.getState().exportProject())
      await page.evaluate(() => window.__store.getState().undo())
      assert.equal(await page.evaluate(() => window.__store.getState().exportProject()), before)
      await page.evaluate(() => window.__store.getState().redo())
      assert.equal(await page.evaluate(() => window.__store.getState().exportProject()), committed)
      await openDraft()
      await page.select('select[aria-label="已摆家具"]', 'living:recognized:chair-drawing')
      await click(page, '删除家具')
      await click(page, '放弃导入 Cancel')
      assert.equal(await page.evaluate(() => window.__store.getState().exportProject()), committed)
      await openDraft()
      for (const { id } of await snapshot(page)) {
        await page.select('select[aria-label="已摆家具"]', id)
        await click(page, '删除家具')
      }
      await page.evaluate(() => {
        window.__draftImport = window.__store.getState().importHome
        window.__store.setState({ importHome: () => { throw new Error('simulated import failure') } })
      })
      await click(page, '生成 3D')
      await page.waitForFunction(() => document.querySelector('.plan-review-controls [role=alert]')?.textContent.includes('simulated import failure'))
      assert.deepEqual(await snapshot(page), [], 'failed import keeps empty draft editable')
      assert.equal(await page.evaluate(() => window.__store.getState().exportProject()), committed)
      await page.evaluate(() => window.__store.setState({ importHome: window.__draftImport }))
      await click(page, '生成 3D')
      await page.waitForSelector('dialog[open]', { hidden: true })
      assert.deepEqual(await page.evaluate(() => window.__store.getState().furniture), [], 'UI can intentionally import no furniture')
      assert.equal(requests, 3, 'editing and retry never re-run AI')
      assert.deepEqual(errors, [])
      console.log(`2D furniture: ${viewport.width}x${viewport.height} passed (touch=${!!viewport.hasTouch})`)
    } finally { await context.close() }
  }
} finally { await browser.close() }
