import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const output = resolve('.local/floor-seams')
await mkdir(output, { recursive: true })
const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = await preparePage(page)
  await page.evaluateOnNewDocument(() => {
    if (!localStorage.getItem('openhome3d')) localStorage.setItem('openhome3d', JSON.stringify({ version: 2, state: {
      home: { rooms: [{ id: 'r', name: 'Test', type: 'living', rect: { x: 0, z: 0, w: 4, d: 4 }, salt: 0, partitionHeight: 0 }], openings: [] }, furniture: [],
    } }))
  })
  await page.goto(appUrl(), { waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true })
  for (const complete of [false, true]) for (const angle of [0, Math.PI / 4]) {
    await page.evaluate(async ({ angle, complete }) => {
      const { architectureToHome } = await import('/src/gen/importArchitecture.ts')
      const rotate = ([x, z]) => [x * Math.cos(angle) - z * Math.sin(angle), x * Math.sin(angle) + z * Math.cos(angle)]
      const space = (id, x, z, w, d, kind = 'room') => ({ id, name: id, type: 'living', kind, levelId: 'L', polygon: [[x,z],[x+w,z],[x+w,z+d],[x,z+d]].map(rotate) })
      const plan = {
        version: 1, levels: [{ id: 'L', name: '一层', elevation: 0, height: 3 }],
        spaces: [space('left', 0, 0, 2, 4), space('right', complete ? 4.24 : 2.24, 0, 2, 4), space('void', 0.4, 0.7, 0.5, 0.5, 'void')],
        walls: [{ id: 'wall', levelId: 'L', start: rotate([2.12, 0]), end: rotate([2.12, 4]), thickness: 0.2, height: 3, kind: 'interior' }],
        openings: [{ id: 'door', wallId: 'wall', kind: 'open', operation: 'open', hinge: 'start', swing: 1, offset: 2, width: 1.2, sill: 0, height: 2.1 }],
        furniture: [], dimensions: [], warnings: [], source: { width: 600, height: 600, bounds: [0,0,600,600], scale: 0.02, confidence: 1 },
      }
      if (complete) {
        const outline = [[0,0],[6.24,0],[6.24,4],[0,4]].map(rotate)
        plan.walls.push(...outline.map((start, i) => ({ id: `outer${i}`, levelId: 'L', start, end: outline[(i + 1) % 4], thickness: 0.2, height: 3, kind: 'exterior' })))
      }
      window.__store.getState().importHome(architectureToHome(plan), undefined, [])
    }, { angle, complete })
    await page.waitForFunction(() => !!window.__three.get().scene.getObjectByName('architecture:L'))
    for (const floorSlab of [true, false]) {
      await page.evaluate(value => window.__store.setState({ floorSlab: value }), floorSlab)
      await page.evaluate(() => new Promise(resolve => {
        let frames = 0
        const tick = () => ++frames === 10 ? resolve() : requestAnimationFrame(tick)
        requestAnimationFrame(tick)
      }))
      const result = await page.evaluate(async ({ angle, complete }) => {
        const { Raycaster, Vector3 } = await import('/node_modules/three/build/three.module.js')
        const root = window.__three.get().scene.getObjectByName('architecture:L')
        root.updateWorldMatrix(true, true)
        const meshes = []
        root.traverse(object => { if (object.type === 'Mesh') meshes.push(object) })
        const hit = (x, z) => new Raycaster(new Vector3(x * Math.cos(angle) - z * Math.sin(angle), 0.3, x * Math.sin(angle) + z * Math.cos(angle)), new Vector3(0,-1,0)).intersectObjects(meshes, false).find(h => Math.abs(h.point.y) < 1e-6)
        return { seams: [2.01, 2.12, complete ? 3.2 : 2.23].map(x => {
          const h = hit(x, 2)
          return !!h && Math.abs(h.uv.x - h.point.x) < 1e-5 && Math.abs(h.uv.y - h.point.z) < 1e-5
        }), void: !!hit(0.65, 0.95), exterior: !!hit(2.01, -0.2) }
      }, { angle, complete })
      assert.deepEqual(result, { seams: [true, true, true], void: false, exterior: false }, 'rendered threshold is continuous, metric UVs match, real openings remain empty')
    }
    await page.click('button[title="顶视图 Top view"]')
    await new Promise(resolve => setTimeout(resolve, 700))
    await page.screenshot({ path: resolve(output, `${complete ? 'complete-' : ''}${angle ? 'diagonal' : 'straight'}.png`) })
  }
  await page.evaluate(() => {
    const plan = structuredClone(window.__store.getState().home.architecture)
    plan.spaces = [{ ...plan.spaces[0], polygon: [[0,0],[2,0],[2,4],[0,4]] },
      { ...plan.spaces[2], polygon: [[1.9,0.5],[2.3,0.5],[2.3,1.5],[1.9,1.5]] }]
    plan.walls = [{ ...plan.walls[0], start: [2.22,0], end: [2.22,4] }]
    window.__store.getState().setArchitecture(plan)
  })
  const repairedFloorAt = async (z = 2) => page.evaluate(async z => {
    const { Raycaster, Vector3 } = await import('/node_modules/three/build/three.module.js')
    const root = window.__three.get().scene.getObjectByName('architecture:L'), meshes = []
    root.updateWorldMatrix(true, true)
    root.traverse(object => { if (object.type === 'Mesh') meshes.push(object) })
    return new Raycaster(new Vector3(2.06,0.3,z), new Vector3(0,-1,0)).intersectObjects(meshes, false).some(hit => Math.abs(hit.point.y) < 1e-6)
  }, z)
  await new Promise(resolve => setTimeout(resolve, 400))
  assert.equal(await repairedFloorAt(), false, 'wide wall seam is visible before repair')
  await page.click('button[title="显示 Display"]')
  await page.click('button[title^="修补当前楼层"]')
  await page.waitForFunction(() => window.__store.getState().home.architecture.levels[0].floorRepair === true)
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(await repairedFloorAt(), true, 'repair button fills the actual rendered gap')
  assert.equal(await repairedFloorAt(1), false, 'button preserves the explicit void')
  await page.screenshot({ path: resolve(output, 'repair-button.png') })
  await page.keyboard.press('Escape')
  await page.click('button[title*="Undo"]')
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(await repairedFloorAt(), false, 'undo removes manual patch')
  await page.click('button[title*="Redo"]')
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(await repairedFloorAt(), true)
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForFunction(() => !!window.__three?.get().scene.getObjectByName('architecture:L'))
  assert.equal(await repairedFloorAt(), true, 'repair survives refresh')
  const beforeWalk = await page.evaluate(() => window.__store.getState().exportProject())
  const walkButton = await page.evaluateHandle(() => [...document.querySelectorAll('.topbar button')].find(b => b.textContent.includes('自由漫游')))
  await walkButton.asElement().click()
  await walkButton.dispose()
  await page.waitForFunction(() => !!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition, { timeout: 60000 })
  await page.focus('.walk-viewer canvas')
  for (let i = 0; i < 13; i++) await page.keyboard.press('ArrowRight')
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowDown')
  const target = await page.evaluate(async () => {
    const { PerspectiveCamera, Vector3 } = await import('/node_modules/three/build/three.module.js')
    const canvas = document.querySelector('.walk-viewer canvas'), b = canvas.getBoundingClientRect()
    const p = JSON.parse(canvas.dataset.walkPosition), yaw = 13 * .12, pitch = -.18 - 7 * .12
    const camera = new PerspectiveCamera(Number(canvas.dataset.walkFov), b.width / b.height, .03, 1000)
    camera.position.set(p[0], 1.6, p[1])
    camera.lookAt(new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)).add(camera.position))
    camera.updateMatrixWorld()
    const v = new Vector3(2.06, 0, 2).project(camera)
    return { x: b.x + (v.x + 1) * b.width / 2, y: b.y + (1 - v.y) * b.height / 2 }
  })
  await page.mouse.click(target.x, target.y)
  await page.waitForFunction(() => document.querySelector('.walk-viewer canvas')?.dataset.walkMoving === 'true')
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.walk-viewer canvas'), p = JSON.parse(canvas.dataset.walkPosition)
    return canvas.dataset.walkMoving === 'false' && Math.hypot(p[0] - 2.06, p[1] - 2) < .01
  }, { timeout: 20000 })
  await page.screenshot({ path: resolve(output, 'walk-repaired-floor.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.walk-dialog', { hidden: true })
  assert.equal(await page.evaluate(() => window.__store.getState().exportProject()), beforeWalk, 'walking on the patch does not change the project')
  assert.deepEqual(errors, [])
  console.log('Floor UI: complete outline, repair, undo, reload and walking to the repaired floor passed')
} finally { await browser.close() }
