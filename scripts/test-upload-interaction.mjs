import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

await mkdir('.local/upload-interaction', { recursive: true })
const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = await preparePage(page)
  page.once('pageerror', e => console.log('PAGE ERROR', e.stack))
  await page.evaluateOnNewDocument(() => {
    if (!localStorage.getItem('openhome3d')) localStorage.setItem('openhome3d', JSON.stringify({ version: 2, state: {
      home: { rooms: [{ id: 'r', name: 'Test', type: 'living', rect: { x: 0, z: 0, w: 10, d: 10 }, salt: 0, partitionHeight: 0 }], openings: [] }, furniture: [],
    } }))
  })
  await page.goto(appUrl(), { waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true })
  let modelFile = process.env.MODEL_FILE
  if (!modelFile) {
    // Self-contained nonzero shape-key fixture; real user assets stay outside the repo.
    const bytes = await page.evaluate(async () => {
      const THREE = await import('/node_modules/three/build/three.module.js')
      const { GLTFExporter } = await import('/node_modules/three/examples/jsm/exporters/GLTFExporter.js')
      const geometry = new THREE.BoxGeometry(1, 1, 1)
      const target = geometry.attributes.position.clone(); target.name = 'Stretch'
      for (let i = 0; i < target.count; i++) target.setY(i, target.getY(i) * 2)
      geometry.morphAttributes.position = [target]
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial())
      mesh.morphTargetInfluences[0] = .4
      return Array.from(new Uint8Array(await new GLTFExporter().parseAsync(mesh, { binary: true })))
    })
    modelFile = resolve('.local/upload-interaction/morph.glb')
    await writeFile(modelFile, Buffer.from(bytes))
  }
  const clickText = async text => {
    const handle = await page.evaluateHandle(text => [...document.querySelectorAll('button')].find(b => b.textContent.includes(text)), text)
    assert.ok(handle.asElement(), `Missing ${text}`)
    await handle.asElement().click(); await handle.dispose()
  }
  await clickText('添加家具')
  await clickText('上传模型')
  await (await page.$('.upload-panel input[type=file]')).uploadFile(modelFile)
  await page.waitForSelector('.size-line', { timeout: 60000 })
  console.log('Model:', await page.$eval('.size-line', e => e.textContent))
  await clickText('添加模型 Add model')
  await page.waitForSelector('.upload-panel', { hidden: true, timeout: 60000 })
  await page.waitForSelector('.mb-grid .card')
  await page.click('.mb-grid .card')
  await page.waitForSelector('dialog[data-modal] .plan-dialog-actions .btn-primary')
  await page.click('dialog[data-modal] .plan-dialog-actions .btn-primary')
  await page.waitForSelector('.mb-grid', { hidden: true, timeout: 60000 })
  const waitModel = () => page.waitForFunction(() => {
    const id = window.__store.getState().furniture[0]?.id
    let meshes = 0
    window.__three.get().scene.getObjectByName(`furniture:${id}`)?.traverse(o => { if (o.isMesh) meshes++ })
    return meshes > 1
  }, { timeout: 60000 })
  await waitModel()
  const weights = () => page.evaluate(() => {
    const result = []
    window.__three.get().scene.traverse(o => {
      if (o.isMesh && o.geometry.morphAttributes.position?.length) {
        result.push(o.morphTargetInfluences)
        if (o.morphTargetInfluences?.length !== o.geometry.morphAttributes.position.length) throw new Error('Missing shape-key weights')
      }
    })
    return result
  })
  const originalWeights = await weights()
  assert.ok(originalWeights.length > 0, 'fixture must have morph targets')
  if (!process.env.MODEL_FILE) assert.ok(originalWeights.some(w => Math.abs(w[0] - .4) < 1e-6), 'preserve nonzero source weights')
  await page.screenshot({ path: '.local/upload-interaction/loaded.png' })
  const before = await page.evaluate(() => window.__three.get().camera.position.toArray())
  await page.mouse.move(1300, 800); await page.mouse.down()
  await page.mouse.move(1160, 700, { steps: 10 }); await page.mouse.up()
  await page.waitForFunction(before => window.__three.get().camera.position.toArray().some((n, i) => Math.abs(n - before[i]) > .1), {}, before)
  const center = await page.evaluate(async () => {
    const { Box3, Vector3 } = await import('/node_modules/three/build/three.module.js')
    const root = window.__three.get(), id = window.__store.getState().furniture[0].id
    const p = new Box3().setFromObject(root.scene.getObjectByName(`furniture:${id}`)).getCenter(new Vector3()).project(root.camera)
    const r = root.gl.domElement.getBoundingClientRect()
    return [r.x + (p.x + 1) / 2 * r.width, r.y + (1 - p.y) / 2 * r.height]
  })
  const at = await page.evaluate(() => window.__store.getState().furniture[0].position)
  await page.mouse.move(...center); await page.mouse.down()
  await page.mouse.move(center[0] + 40, center[1] + 20, { steps: 10 }); await page.mouse.up()
  assert.notDeepEqual(await page.evaluate(() => window.__store.getState().furniture[0].position), at, 'model can be dragged')
  assert.equal(await page.evaluate(() => window.__three.get().controls.enabled), true)
  await page.evaluate(() => window.__store.getState().select(null))
  await page.evaluate(async () => {
    const { exportCompleteProject, importCompleteProject } = await import('/src/lib/projectPackage.ts')
    await importCompleteProject(await exportCompleteProject())
  })
  await waitModel()
  assert.deepEqual(await weights(), originalWeights, 'project roundtrip preserves shape keys')
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true })
  await waitModel()
  assert.deepEqual(await weights(), originalWeights, 'reload preserves shape keys')
  assert.deepEqual(errors, [])
  console.log('Upload: shape keys, orbit, drag, project roundtrip and reload passed')
} finally { await browser.close() }
