import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const mode = 'button.hardscape-toggle', plan = 'svg[aria-label="水电布线平面图"]'
const output = '.local/hardscape-ui'
await mkdir(output, { recursive: true })
const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = await preparePage(page)
  const button = label => page.locator(`::-p-text(${label})`).click()
  async function undo() {
    await page.keyboard.down('Control')
    await page.keyboard.press('z')
    await page.keyboard.up('Control')
  }
  const routes = () => page.evaluate(() => window.__store.getState().utilityRoutes)
  async function point(x, z) {
    const screen = await page.$eval(plan, (svg, [x, z]) => {
      const p = new DOMPoint(x, z).matrixTransform(svg.getScreenCTM())
      return [p.x, p.y]
    }, [x, z])
    await page.mouse.click(...screen)
  }
  const routeList = () => page.$$eval('button[data-route-id]', rows => rows.map(r => r.dataset.routeId))
  const visible3D = (prefix = 'utility-route:') => page.evaluate(prefix => {
    const ids = []
    window.__three.get().scene.traverseVisible(o => {
      if (o.name.startsWith(prefix)) ids.push(o.name.slice(prefix.length))
    })
    return ids
  }, prefix)
  const screen3D = (x, z, height = 0) => page.evaluate(([x, z, height]) => {
    const { gl, camera } = window.__three.get()
    const bounds = gl.domElement.getBoundingClientRect()
    const p = camera.position.clone().set(x, height, z).project(camera)
    const screen = [bounds.left + (1 + p.x) * bounds.width / 2, bounds.top + (1 - p.y) * bounds.height / 2]
    if (document.elementFromPoint(...screen) !== gl.domElement) throw new Error('3D drawing area is covered')
    return screen
  }, [x, z, height])
  const click3D = async (x, z, height) => page.mouse.click(...await screen3D(x, z, height))
  const furnishings = () => page.evaluate(() => {
    const { home, furniture, showFurniture } = window.__store.getState()
    return { home, furniture, showFurniture }
  })
  await page.goto(appUrl(), { waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true })
  await page.evaluate(async () => {
    const { getModel, defaultParams } = await import('/src/models/registry.ts')
    const room = (id, name, type, x) => ({ id, name, type, rect: { x, z: -10, w: 6, d: 5 }, partitionHeight: 0, salt: 0 })
    const rooms = [room('a', '厨房', 'kitchen', 10), room('b', '客厅', 'living', 16)]
    const chair = { id: 'chair', roomId: 'b', modelId: 'builtin:chair', label: '椅子', position: [0, 0], rotationY: 0, scale: 1, params: defaultParams(getModel('builtin:chair')) }
    const sheet = document.createElement('canvas')
    sheet.width = 240; sheet.height = 100
    const pen = sheet.getContext('2d')
    pen.fillStyle = 'white'; pen.fillRect(0,0,240,100)
    pen.lineWidth = 3
    rooms.forEach((room,i) => { pen.strokeRect(12+i*108,8,108,84); pen.strokeText(room.name,54+i*108,52) })
    window.__store.getState().importHome({ rooms, openings: [] }, sheet.toDataURL())
    window.__store.setState({ furniture: [chair] })
    window.__store.getState().select(chair.id)
  })
  const furnished = await furnishings()
  assert.deepEqual(await visible3D('furniture:'), ['chair'])
  const canvas = await page.$('.app-canvas canvas')
  await page.click(mode)
  await page.waitForSelector('[aria-label="布线工具"]', { visible: true })
  assert.equal(await page.$(plan), null)
  assert.ok(await page.evaluate(el => el === window.__three.get().gl.domElement && !el.closest('[inert]'), canvas))
  assert.deepEqual(await visible3D('furniture:'), [], 'the hardscape room opens empty')
  assert.ok(await page.evaluate(() => {
    let hasShell = false
    window.__three.get().scene.traverseVisible(o => {
      if (o.geometry?.userData.finishRooms?.includes('a') && o.geometry.userData.finishRooms.includes('b')) hasShell = true
    })
    return hasShell
  }), 'the original two-room shell is visible')
  await page.keyboard.press('Delete')
  assert.deepEqual(await furnishings(), furnished, 'hardscape protects furniture data and display settings')
  await page.click('button[title="顶视图 Top view"]')
  await page.waitForFunction(() => window.__three.get().controls.getPolarAngle() < .02)
  await page.click('button[aria-label="电线"]')
  const floorPoints = [[14, -10], [16, -10]]
  for (const [x, z] of floorPoints) await click3D(x, z)
  const reference = '.hardscape-workspace .plan-minimap-img'
  const checkReference = async () => {
    const draft = await page.$eval('.hs-help', el => el.textContent)
    const src = await page.$eval(reference + ' img', img => img.src)
    await page.click(reference)
    await page.waitForSelector('dialog[open] .plan-dialog-image')
    assert.equal(await page.$eval('dialog .plan-dialog-image', img => img.src),src)
    await page.keyboard.press('Escape')
    await page.waitForSelector('dialog[open]',{ hidden:true })
    assert.equal(await page.$eval('.hs-help', el => el.textContent), draft)
  }
  await checkReference()
  const [sx, sy] = await screen3D(15, -9)
  const camera = () => page.evaluate(() => window.__three.get().camera.position.toArray())
  const beforeDrag = await camera()
  await page.mouse.move(sx, sy); await page.mouse.down()
  await page.mouse.move(sx + 38, sy + 10, { steps: 8 }); await page.mouse.up()
  assert.notDeepEqual(await camera(), beforeDrag, 'dragging orbits the hardscape room')
  await button('平面布线')
  await point(17, -9)
  await checkReference()
  await button('查看 3D 空房')
  await button('完成布线')
  const [in3D] = await routes()
  assert.equal(in3D.kind, 'electric')
  floorPoints.push([17, -9])
  assert.equal(in3D.points.length, 3, 'a draft survives view changes and orbiting does not place a point')
  in3D.points.forEach(([x, z], i) => assert.ok(Math.hypot(x - floorPoints[i][0], z - floorPoints[i][1]) < .1))
  assert.deepEqual(await visible3D(), [in3D.id])
  await button('平面布线')
  await page.waitForSelector(plan, { visible: true })
  assert.deepEqual(await routeList(), [in3D.id], 'the plan shares the route drawn in the empty 3D room')
  await page.click(`button[data-route-id="${in3D.id}"]`); await button('删除线路')
  await page.keyboard.press('Delete')
  assert.deepEqual(await furnishings(), furnished)
  await page.click('button[aria-label="水管"]')
  await point(8, -12); await point(8, -9); await point(9, -9)
  await button('撤回上一点'); await point(11, -9); await button('完成布线')
  const note = '.hs-annotation input'
  await page.focus(note)
  await page.keyboard.sendCharacter(' 厨房冷水管 ')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.hs-plan-label', el => el.textContent), '厨房冷水管')
  await undo()
  assert.equal((await routes())[0].label, undefined)
  await page.focus(note)
  await page.keyboard.sendCharacter('厨房冷水管')
  await page.keyboard.press('Tab')
  const [water] = await routes()
  assert.equal(water.label, '厨房冷水管')
  assert.equal(water.kind, 'water'); assert.equal(water.levelId, 'base')
  const expected = [[8, -12], [8, -9], [11, -9]]
  assert.equal(water.points.length, expected.length)
  water.points.forEach(([x, z], i) => assert.ok(Math.hypot(x - expected[i][0], z - expected[i][1]) < .05))
  await page.click('button[aria-label="电线"]')
  await point(14, -10); await button('取消草稿')
  assert.deepEqual(await routes(), [water])
  await point(14, -12); await point(18, -12); await point(18, -9); await button('完成布线')
  const [, wire] = await routes()
  assert.equal(wire.kind, 'electric')
  await button('调整线路'); await button('撤回上一点'); await point(17, -10)
  await button('取消草稿')
  assert.deepEqual(await routes(), [water, wire], 'cancelling edits preserves the saved route')
  await button('调整线路'); await button('撤回上一点'); await point(17, -10)
  await button('保存调整')
  const [unchanged, adjusted] = await routes()
  assert.deepEqual(unchanged, water)
  assert.deepEqual(adjusted, { ...wire, points: [...wire.points.slice(0, -1), [17, -10]] }, 'edit updates the existing route in place')
  await undo()
  assert.deepEqual(await routes(), [water, wire], 'one undo restores the original route')
  await page.screenshot({ path: `${output}/plan.png` })
  await page.click(`button[data-route-id="${wire.id}"]`); await button('删除线路')
  assert.deepEqual(await routes(), [water])
  await undo()
  assert.deepEqual(await routes(), [water, wire])
  await button('查看 3D 空房')
  await page.waitForSelector(plan, { hidden: true })
  assert.deepEqual(await visible3D(), [water.id, wire.id])
  await page.waitForSelector('.hs-3d-label', { visible: true })
  assert.equal(await page.$eval('.hs-3d-label', el => el.textContent), water.label)
  assert.deepEqual(await visible3D('furniture:'), [])
  await page.click('button[title="重置视角 Reset view"]')
  await page.waitForFunction(() => Math.abs(window.__three.get().controls.getPolarAngle() - Math.acos(1 / Math.sqrt(3))) < .01)
  const otherWater = await page.evaluate(() => window.__store.getState().addUtilityRoute('water', 'base', [[10, -12], [11, -12]]))
  const waitForHighlight = selected => page.waitForFunction((ids, selected) => ids.every(id => {
    const route = window.__three.get().scene.getObjectByName(`utility-route:${id}`)
    return route?.children.length === 2 && route.children.every(({ material }) => {
      const lit = material.emissive.getHex() !== 0 && material.emissiveIntensity > 0
      return lit === (id === selected)
    })
  }), {}, [water.id, otherWater, wire.id], selected)
  await page.click(`button[data-route-id="${water.id}"]`)
  await waitForHighlight(water.id)
  await page.click(`button[data-route-id="${otherWater}"]`)
  await waitForHighlight(otherWater)
  await page.click(`button[data-route-id="${wire.id}"]`)
  await waitForHighlight(wire.id)
  await page.screenshot({ path: `${output}/3d.png` })
  await page.click('button[aria-label="水管"]')
  await waitForHighlight(null)
  await page.click(`button[data-route-id="${otherWater}"]`); await button('删除线路')
  await click3D(15, -10.5)
  await click3D(15, -12.5, .2)
  await click3D(15, -12.5, 1.6)
  await click3D(17, -12.5, 1.6)
  await button('完成布线')
  const [, , wall] = await routes()
  const [start, foot, low, high, end] = wall.points
  assert.equal(wall.points.length, 5, 'floor-to-wall inserts a bend at the foot of the wall')
  assert.deepEqual([start[2] ?? 0, foot[2] ?? 0], [0, 0])
  assert.deepEqual(foot.slice(0, 2), low.slice(0, 2))
  assert.deepEqual(low.slice(0, 2), high.slice(0, 2), 'the vertical riser stays against one wall position')
  assert.ok(Math.abs(low[2] - .2) < .08 && Math.abs(high[2] - 1.6) < .08)
  assert.equal(high[2], end[2]); assert.ok(end[0] - high[0] > 1.8 && Math.abs(end[1] - high[1]) < .02)
  const length = wall.points.slice(1).reduce((m, [x, z, h = 0], i) => {
    const [px, pz, ph = 0] = wall.points[i]
    return m + Math.hypot(x - px, z - pz, h - ph)
  }, 0)
  assert.equal(await page.$eval(`button[data-route-id="${wall.id}"] small`, el => el.textContent.trim()), `${length.toFixed(2)} m`)
  const jointHeights = await page.evaluate(id => {
    const group = window.__three.get().scene.getObjectByName(`utility-route:${id}`)
    const joints = group.children[1], matrix = joints.matrix.clone(), p = joints.position.clone()
    return Array.from({ length: joints.count }, (_, i) => {
      joints.getMatrixAt(i, matrix)
      return joints.localToWorld(p.setFromMatrixPosition(matrix)).y
    })
  }, wall.id)
  assert.ok(jointHeights.every((y, i) => Math.abs(y - (wall.points[i][2] ?? 0)) < .09), '3D joints follow saved elevations')
  await page.screenshot({ path: `${output}/wall.png` })
  await button('调整线路'); await button('撤回上一点'); await click3D(18, -12.5, 1.6); await button('保存调整')
  const [, , editedWall] = await routes()
  assert.deepEqual(editedWall.points.slice(0, -1), wall.points.slice(0, -1))
  assert.ok(editedWall.points.at(-1)[0] - end[0] > .8 && editedWall.points.at(-1)[2] === high[2])
  await button('返回家具设计')
  assert.deepEqual(await visible3D(), [])
  assert.deepEqual(await visible3D('furniture:'), ['chair'])
  assert.deepEqual(await furnishings(), furnished)
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true })
  assert.deepEqual(await routes(), [water, wire, editedWall])
  assert.deepEqual(await furnishings(), furnished)
  assert.deepEqual(await visible3D(), [])
  assert.deepEqual(await visible3D('furniture:'), ['chair'])
  await page.click(mode)
  assert.deepEqual(await visible3D(), [water.id, wire.id, wall.id], 'saved routes reappear in the empty room')
  await button('平面布线'); await page.click(`button[data-route-id="${wall.id}"]`)
  const projected = await page.$eval(`${plan} g[data-selected="true"]`, group => ({
    line: group.querySelector('polyline').getAttribute('points'),
    risers: [...group.querySelectorAll('circle title')].map(title => title.textContent),
  }))
  assert.equal(projected.line, editedWall.points.map(([x, z]) => `${x},${z}`).join(' '))
  assert.ok(projected.risers.some(label => label.includes('竖向管段') && label.includes(`${high[2].toFixed(2)} m`)))
  await button('返回家具设计')
  assert.deepEqual(await visible3D('furniture:'), ['chair'], 'the plan can exit directly to furniture design')
  await button('自由漫游 Walk')
  await page.waitForSelector('.walk-viewer canvas[data-walk-position]', { timeout: 60000 })
  assert.deepEqual(await visible3D(), [], 'construction overlays stay out of the finished walkthrough')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.walk-dialog', { hidden: true })

  await page.evaluate(async () => {
    const { architectureToHome } = await import('/src/gen/importArchitecture.ts')
    const levels = [{ id: 'L1', name: '一层', elevation: 0, height: 3 }, { id: 'L2', name: '二层', elevation: 3, height: 3 }]
    const spaces = levels.map(l => ({ id: `room-${l.id}`, name: l.name, type: 'living', kind: 'room', levelId: l.id,
      polygon: [[0, 0], [4, 0], [4, 3], [0, 4]] }))
    levels.push({ id: 'empty', name: '空楼层', elevation: 6, height: 3 })
    const walls = [{ id: 'slanted', levelId: 'L2', start: [0, .4], end: [4, 1.4], thickness: .12, height: 2.8, kind: 'interior' }]
    window.__store.getState().importHome(architectureToHome({ version: 1, levels, spaces, walls, openings: [], furniture: [],
      dimensions: [], warnings: [], source: { width: 400, height: 400, bounds: [0, 0, 400, 400], scale: .01, confidence: 1 } }), undefined, [])
  })
  await page.click(mode)
  assert.deepEqual(await visible3D('architecture:'), ['L1'])
  assert.equal(await page.$(reference),null,'a project without an original image has no thumbnail')
  await button('平面布线')
  assert.equal(await page.$eval('select[aria-label="布线楼层"] option[value="empty"]', option => option.disabled), true)
  await point(.5, 1); await point(1.5, 1); await button('完成布线')
  const [lower] = await routes()
  assert.equal(lower.levelId, 'L1')
  await point(2, 2)
  await page.select('select[aria-label="布线楼层"]', 'L2')
  assert.deepEqual(await routeList(), [])
  await point(1, 1); await point(1, 2); await button('完成布线')
  const [, upper] = await routes()
  assert.equal(upper.levelId, 'L2'); assert.equal(upper.points.length, 2, 'draft cleared on level change')
  await button('查看 3D 空房')
  assert.deepEqual(await visible3D(), [upper.id], '3D follows the selected floor')
  assert.deepEqual(await visible3D('architecture:'), ['L2'])
  await click3D(1.5, .84, 1.3); await click3D(2.5, 1.09, 1.3); await button('完成布线')
  const diagonal = (await routes()).at(-1)
  assert.equal(diagonal.levelId, 'L2'); assert.equal(diagonal.points.length, 2)
  const [[ax, az, ah], [bx, bz, bh]] = diagonal.points
  assert.ok(Math.abs(ah - 1.3) < .1 && ah === bh, 'upper-floor wall heights are local to the floor')
  assert.ok(bx - ax > .8 && Math.abs((bz - az) / (bx - ax) - .25) < .04, 'wiring follows the angled wall face')
  await page.select('select[aria-label="布线楼层"]', 'L1')
  assert.deepEqual(await routeList(), [lower.id])
  assert.deepEqual(await visible3D(), [lower.id])
  assert.deepEqual(await visible3D('architecture:'), ['L1'])
  await button('返回家具设计')
  assert.deepEqual(await visible3D(), [])
  assert.deepEqual(errors, [])
  console.log('Hardscape UI: floor and wall routing, 3D lengths and elevations, angled walls, editing, undo, reload and per-floor isolation passed')
} finally { await browser.close() }
