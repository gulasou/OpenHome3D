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
  assert.deepEqual(errors, [])
  console.log('Floor UI: complete outline, straight/diagonal thresholds, slab thickness, texture coordinates, voids and exterior passed')
} finally { await browser.close() }
