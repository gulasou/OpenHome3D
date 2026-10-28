import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

await mkdir('.local/lighting', { recursive: true })
const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  let aiWrites = 0
  const errors = await preparePage(page, request => {
    if (request.method() !== 'GET') aiWrites++
    return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, codex: { available: true }, busy: false }) })
  })
  await page.evaluateOnNewDocument(() => {
    if (!localStorage.getItem('openhome3d')) localStorage.setItem('openhome3d', JSON.stringify({ version: 2, state: {
      home: { rooms: [{ id: 'r', name: '客厅', type: 'living', rect: { x: 0, z: 0, w: 4, d: 4 }, salt: 0, partitionHeight: 0 }], openings: [] }, furniture: [],
    } }))
  })
  await page.goto(appUrl(), { waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true })
  const lights = () => page.evaluate(() => {
    const scene = window.__three.get().scene, sun = scene.getObjectByName('scene-sun')
    return { ambient: scene.getObjectByName('scene-ambient').intensity, intensity: sun.intensity,
      position: sun.position.toArray(), color: sun.color.getHexString(), shadows: sun.castShadow }
  })
  const panorama = () => page.evaluate(async () => {
    const { captureTour } = await import('/src/three/panoramaCapture.ts')
    const tour = await captureTour(window.__three, [{ id: 'r', name: '客厅', levelId: 'base', levelName: '本层', position: [0,1.6,0] }], new AbortController().signal, () => {})
    const img = new Image(); img.src = tour.nodes[0].image; await img.decode()
    return { image: img.src, width: img.width, height: img.height }
  })
  const original = await lights(), before = await page.evaluate(() => window.__store.getState().exportProject())
  assert.equal(original.ambient, 1.35); assert.equal(original.intensity, 2.2)
  const originalPanorama = await panorama()
  assert.deepEqual([originalPanorama.width, originalPanorama.height], [2048, 1024])
  await page.click('button[title="显示 Display"]')
  await page.click('.lighting-control summary')
  // Keyboard input exercises the actual sliders and must not nudge scene objects.
  for (const [label, key] of [['环境亮度 Ambient', 'Home'], ['主光亮度 Sun', 'End'], ['光照方向 Direction', 'End'], ['光源高度 Height', 'End']]) {
    await page.focus(`input[aria-label="${label}"]`)
    await page.keyboard.press(key)
  }
  await page.$eval('input[aria-label="主光颜色 Light color"]', input => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '#88bbff')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.click('.lighting-control .cbx')
  await page.waitForFunction(() => window.__three.get().scene.getObjectByName('scene-sun').intensity === 6)
  const adjusted = await lights()
  assert.equal(adjusted.ambient, 0); assert.equal(adjusted.shadows, false)
  assert.equal(adjusted.color, '88bbff'); assert.equal(adjusted.position[1], 30)
  assert.ok(Math.abs(adjusted.position[0] + original.position[0]) < 1e-8)
  assert.ok(Math.abs(adjusted.position[2] + original.position[2]) < 1e-8)
  await page.screenshot({ path: '.local/lighting/controls.png' })
  await page.keyboard.press('Escape')
  const adjustedPanorama = await panorama()
  assert.notEqual(adjustedPanorama.image, originalPanorama.image, 'lighting changes actual panorama pixels')
  assert.deepEqual(await lights(), adjusted, 'capture preserves lighting')
  const walk = await page.evaluateHandle(() => [...document.querySelectorAll('.topbar button')].find(b => b.textContent.includes('自由漫游')))
  await walk.asElement().click(); await walk.dispose()
  await page.waitForFunction(() => !!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition, { timeout: 60000 })
  assert.deepEqual(await lights(), adjusted, 'walkthrough uses adjusted lights')
  await page.keyboard.press('Escape')
  await page.waitForSelector('dialog[open]', { hidden: true })
  await page.click('button[title="显示 Display"]')
  await page.click('.lighting-control summary')
  await page.click('.lighting-control button')
  await page.waitForFunction(() => window.__three.get().scene.getObjectByName('scene-sun').intensity === 2.2)
  assert.deepEqual(await lights(), original, 'reset restores all light properties')
  await page.focus('input[aria-label="环境亮度 Ambient"]'); await page.keyboard.press('End')
  assert.equal(await page.evaluate(() => window.__store.getState().exportProject()), before, 'debug controls do not modify project')
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true })
  assert.deepEqual(await lights(), original, 'session-only settings reset on reload')
  assert.equal(aiWrites, 0); assert.deepEqual(errors, [])
  console.log('Lighting: UI controls, direction, colour, shadows, reset, panorama pixels, walkthrough, project isolation and reload passed')
} finally { await browser.close() }
