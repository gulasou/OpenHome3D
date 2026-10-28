import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const output = resolve('.local/wall-texture-ui')
await mkdir(output, { recursive: true })
const fixture = JSON.parse(await readFile(new URL('./fixtures/plan-precision.json', import.meta.url), 'utf8'))
fixture.walls.push({ id: 'diagonal', levelId: 'L2', start: [600, 700], end: [900, 400], thickness: 20, height: 2.8, kind: 'interior' })
fixture.openings.push({ id: 'diagonal-window', wallId: 'diagonal', kind: 'window', offset: 210, width: 100, sill: .8, height: 1.2, operation: 'fixed', hinge: 'start', swing: 1 })
const browser = await launchBrowser()
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const seedEmpty = page => page.evaluateOnNewDocument(() => {
  if (!localStorage.getItem('openhome3d')) localStorage.setItem('openhome3d', JSON.stringify({ version: 2, state: {
    home: { rooms: [{ id:'empty',name:'Test',type:'living',rect:{x:0,z:0,w:4,d:4},salt:0,partitionHeight:0 }],openings:[] },furniture:[],
  } }))
})
const ref = page => page.evaluate(() => window.__store.getState().wallTexture)
async function click(page, text, root = 'body') {
  const h = await page.evaluateHandle(({ text, root }) => [...document.querySelectorAll(`${root} button`)].find(b => b.textContent.includes(text)), { text, root })
  assert.ok(h.asElement(), text); await h.asElement().click(); await h.dispose()
}
async function ready(page) {
  await page.waitForFunction(() => {
    const s = window.__store.getState(), a = window.__three.get().scene.getObjectByName('wall-texture-assets')?.userData
    return a?.key === (s.wallTexture?.key ?? null) && a.ready && !a.error
  })
}
async function upload(page, path) {
  const previous = await ref(page)
  await (await page.$('[aria-label="上传墙面贴图"]')).uploadFile(path)
  await page.waitForFunction(key => !!window.__store.getState().wallTexture && window.__store.getState().wallTexture.key !== key, {}, previous?.key)
  await ready(page)
  return ref(page)
}
const inspect = page => page.evaluate(() => {
  const walls = [], other = []
  window.__three.get().scene.traverse(o => {
    const material = Array.isArray(o.material) ? o.material[0] : o.material
    if (!o.isMesh || !material.color) return
    if (material.map && !material.userData.shared) {
      const { position: p, normal: n, uv } = o.geometry.attributes, front = [...Array(p.count).keys()].filter(i => n.getZ(i) > .99)
      const origin = front[0], metric = front.every(i => Math.abs(uv.getX(i) - uv.getX(origin) - (p.getX(i) - p.getX(origin))) < 1e-5 && Math.abs(uv.getY(i) - uv.getY(origin) - (p.getY(i) - p.getY(origin))) < 1e-5)
      const m = o.matrixWorld.elements
      walls.push({ geometry: o.geometry.uuid, map: material.map.uuid, repeat: material.map.repeat.toArray(), color: material.color.getHexString(), opaque: !material.transparent, size: [material.map.image.naturalWidth, material.map.image.naturalHeight], uv: !!uv, metric, diagonal: Math.abs(m[0]) > .1 && Math.abs(m[2]) > .1 })
    }
    else other.push([o.uuid, material.color.getHexString()])
  })
  return { walls, other }
})
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844, isMobile: true, hasTouch: true }, { width: 844, height: 390, isMobile: true, hasTouch: true }].filter(v => !process.env.DESKTOP_ONLY || !v.isMobile)) {
    const context = await browser.createBrowserContext(), page = await context.newPage()
    try {
      await page.setViewport(viewport)
      await seedEmpty(page)
      let aiWrites = 0
      const errors = await preparePage(page, request => {
        if (request.method() !== 'GET') aiWrites++
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, codex: { available: true }, busy: false }) })
      })
      await page.goto(appUrl(), { waitUntil: 'networkidle0' }); await page.waitForSelector('.loading-veil', { hidden: true })
      const images = await page.evaluate(() => [false, true].map(second => {
        const c = document.createElement('canvas'); c.width = second ? 256 : 3000; c.height = second ? 256 : 1500
        const x = c.getContext('2d'); x.scale(c.width / 256, c.height / 128)
        x.fillStyle = second ? '#d55e43' : '#1764be'; x.fillRect(0, 0, 256, 128)
        x.fillStyle = '#f9d24a'; x.fillRect(0, 0, 128, 64); x.fillRect(128, 64, 128, 64)
        x.clearRect(160, 10, 25, 25)
        x.fillStyle = 'black'; x.font = '22px sans-serif'; x.fillText('UP ↑ →', 8, 30)
        return c.toDataURL('image/png')
      }))
      const paths = images.map((_, i) => resolve(output, `pattern-${i}.png`))
      for (let i = 0; i < paths.length; i++) await writeFile(paths[i], Buffer.from(images[i].split(',')[1], 'base64'))
      if (!viewport.hasTouch) {
        const formats = await page.evaluate(async () => {
          const { prepareWallTexture } = await import('/src/lib/wallTexture.ts')
          const c = document.createElement('canvas'); c.width = 32; c.height = 16
          const x = c.getContext('2d'); x.fillStyle = 'red'; x.fillRect(0, 0, 8, 16)
          const output = []
          for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
            const blob = await new Promise(resolve => c.toBlob(resolve, type)), result = await prepareWallTexture(blob)
            const check = document.createElement('canvas'); check.width = 32; check.height = 16
            const pixels = check.getContext('2d'); pixels.drawImage(result.image, 0, 0)
            output.push({ type: blob.type, size: [result.image.width, result.image.height], pixel: [...pixels.getImageData(25, 8, 1, 1).data] })
          }
          return output
        })
        assert.deepEqual(formats.map(f => f.type), ['image/jpeg', 'image/png', 'image/webp'])
        assert.ok(formats.every(f => f.size[0] === 32 && f.size[1] === 16))
        assert.ok(formats.slice(1).every(f => f.pixel.every(v => v >= 250)), 'transparent PNG/WebP areas become opaque white')
      }
      for (const architectural of [false, true]) {
        await page.evaluate(async ({ architectural, fixture }) => {
          const s = window.__store.getState()
          s.setWallTexture(null); s.setStructure({ wallColor: '#6fa8dc' })
          if (architectural) s.importHome((await import('/src/gen/importPlan.ts')).planJsonToHome(fixture).home, undefined, [])
          else window.__store.setState({ home: { rooms: [{ id: 'room', name: '贴图测试', type: 'living', rect: { x: 0, z: 0, w: 6, d: 6 }, partitionHeight: 1.2, salt: 0 }], openings: [{ id: 'window', a: 'room', b: 'exterior', side: 'n', offset: 3, width: 1, kind: 'window' }] }, furniture: [], activeRoomId: 'room' })
        }, { architectural, fixture })
        await pause(200)
        const structure = await page.evaluate(() => JSON.stringify([window.__store.getState().home, window.__store.getState().furniture]))
        await page.click('button[title="显示 Display"]')
        const first = await upload(page, paths[0])
        let rendered = await inspect(page)
        assert.ok(rendered.walls.length > 0)
        assert.equal(new Set(rendered.walls.map(w => w.map)).size, 1, 'one shared GPU texture')
        assert.ok(rendered.walls.every(w => w.color === 'ffffff' && w.opaque && w.uv && w.size[0] === 2048 && w.size[1] === 1024))
        assert.ok(rendered.walls.every(w => w.metric), 'UV spacing follows wall-local metres on every split piece')
        if (architectural) assert.ok(rendered.walls.some(w => w.diagonal), 'include an oblique wall with a window')
        assert.deepEqual(rendered.walls[0].repeat, [1, 2])
        const width = await page.$('[aria-label="纹理宽度（米）"]')
        await width.click({ clickCount: 3 }); await page.keyboard.press('Backspace'); await width.type('2'); await page.keyboard.press('Enter')
        await page.waitForFunction(() => window.__store.getState().wallTexture.widthM === 2)
        const resized = await inspect(page)
        assert.deepEqual(resized.walls[0].repeat, [.5, 1])
        assert.deepEqual(resized.walls.map(w => w.geometry), rendered.walls.map(w => w.geometry), 'resizing does not rebuild walls')
        assert.deepEqual(resized.other, rendered.other, 'floors, frames and other materials do not change')
        await page.evaluate(() => {
          window.__disposedTexture = false
          window.__three.get().scene.traverse(o => { if (o.isMesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.map?.addEventListener('dispose', () => { window.__disposedTexture = true }) })
        })
        const second = await upload(page, paths[1])
        assert.equal(second.widthM, 1)
        assert.equal(await page.evaluate(() => window.__disposedTexture), true)
        await click(page, '移除贴图', '.display-pop'); await ready(page)
        assert.equal((await inspect(page)).walls.length, 0)
        await page.keyboard.press('Escape'); await page.click('.topbar button[title*="Undo"]'); await ready(page)
        assert.deepEqual(await ref(page), second)
        await page.click('.topbar button[title*="Undo"]'); await ready(page)
        assert.deepEqual(await ref(page), { ...first, widthM: 2 })
        await page.click('.topbar button[title*="Redo"]'); await ready(page)
        await page.click('button[title="显示 Display"]')
        // Invalid files and failed persistence leave the selected image untouched.
        const bad = resolve(output, 'invalid.png'); await writeFile(bad, 'not an image')
        await (await page.$('[aria-label="上传墙面贴图"]')).uploadFile(bad)
        await page.waitForSelector('.wall-texture-control [role="alert"]')
        assert.deepEqual(await ref(page), second)
        if (!viewport.hasTouch) {
          const large = resolve(output, 'oversize.png'); await writeFile(large, Buffer.alloc(10 * 1024 * 1024 + 1))
          await (await page.$('[aria-label="上传墙面贴图"]')).uploadFile(large)
          await page.waitForFunction(() => document.querySelector('.wall-texture-control [role="alert"]')?.textContent.includes('10 MB'))
          assert.deepEqual(await ref(page), second)
          await page.evaluate(() => {
            const original = IDBDatabase.prototype.transaction
            IDBDatabase.prototype.transaction = function(...args) { if (args[1] === 'readwrite') { IDBDatabase.prototype.transaction = original; throw new Error('simulated disk full') } return original.apply(this, args) }
          })
          await (await page.$('[aria-label="上传墙面贴图"]')).uploadFile(paths[0])
          await page.waitForFunction(() => document.querySelector('.wall-texture-control [role="alert"]')?.textContent.includes('simulated disk full'))
          assert.deepEqual(await ref(page), second)
          // Delay only the first decode; a later choice or explicit cancel wins.
          for (const cancel of [false, true]) {
            await page.evaluate(() => {
              const original = HTMLImageElement.prototype.decode
              HTMLImageElement.prototype.decode = function() { HTMLImageElement.prototype.decode = original; return new Promise(resolve => { window.__releaseDecode = () => original.call(this).then(resolve) }) }
            })
            await (await page.$('[aria-label="上传墙面贴图"]')).uploadFile(paths[0])
            await page.waitForFunction(() => typeof window.__releaseDecode === 'function')
            if (cancel) await click(page, '取消上传', '.display-pop')
            else await upload(page, paths[1])
            const kept = await ref(page)
            await page.evaluate(() => { window.__releaseDecode(); delete window.__releaseDecode })
            await pause(150); assert.deepEqual(await ref(page), kept, 'late decode cannot replace current picture')
          }
        }
        await page.$eval('.display-pop', n => { n.scrollTop = 0 })
        await page.screenshot({ path: resolve(output, `${architectural ? 'architectural' : 'ordinary'}-${viewport.width}.png`) })
        const bounds = await page.$eval('.display-pop', n => { const b = n.getBoundingClientRect(); return { visible: b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, scrollable: getComputedStyle(n).overflowY, minButton: Math.min(...[...n.querySelectorAll('.wall-texture-control button')].map(b => b.getBoundingClientRect().height)) } })
        assert.equal(bounds.visible, true); assert.equal(bounds.scrollable, 'auto'); assert.ok(bounds.minButton >= 44)
        await page.$eval('.wall-texture-control button:last-of-type', b => b.scrollIntoView({ block: 'nearest' }))
        assert.equal(await page.$eval('.wall-texture-control button:last-of-type', b => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight }), true)
        await page.keyboard.press('Escape')
        await click(page, '自由漫游', '.topbar')
        await page.waitForFunction(() => !!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition, { timeout: 60000 })
        assert.ok((await inspect(page)).walls.length > 0)
        await page.keyboard.press('Escape'); await page.waitForSelector('dialog[open]', { hidden: true })
        assert.equal(await page.evaluate(() => JSON.stringify([window.__store.getState().home, window.__store.getState().furniture])), structure)
      }
      const packed = await page.evaluate(async () => (await import('/src/lib/projectPackage.ts')).exportCompleteProject())
      assert.ok(JSON.parse(packed).wallTexture.image.startsWith('data:image/jpeg;base64,'))
      assert.equal('wallTexture' in JSON.parse(packed).scene, false, 'local asset references never enter the package')
      assert.equal(await page.evaluate(() => localStorage.getItem('openhome3d').includes('data:image')), false)
      await page.reload({ waitUntil: 'networkidle0' }); await ready(page)
      assert.ok((await inspect(page)).walls.length > 0)
      if (!viewport.hasTouch) {
        const capture = await page.evaluate(async () => {
          const { tourRooms, suggestViewpoint } = await import('/src/lib/panorama.ts'), { generatePanoramaTour } = await import('/src/three/runtime.ts')
          const s = window.__store.getState(), room = tourRooms(s.home, s.wallHeight)[0], at = suggestViewpoint(s.home, s.furniture, room), gl = window.__three.get().gl, original = gl.render
          const { set } = await import('/node_modules/idb-keyval/dist/index.js'), { loadWallTexture } = await import('/src/lib/wallTexture.ts')
          const imageData = (await loadWallTexture(s.wallTexture.key)).data, key = 'wall-texture:slow-load'
          await set(key, imageData)
          const decode = HTMLImageElement.prototype.decode
          let released = false, faces = 0
          HTMLImageElement.prototype.decode = function() {
            HTMLImageElement.prototype.decode = decode
            return new Promise((resolve, reject) => setTimeout(() => { released = true; decode.call(this).then(resolve, reject) }, 500))
          }
          s.setWallTexture({ key, widthM: 1 })
          gl.render = function(scene, camera) {
            if (camera.parent?.type === 'CubeCamera') {
              if (!released) throw Error('capture did not wait for image decode')
              if (!scene.getObjectByName('wall-texture-assets')?.userData.ready) throw Error('texture not ready at capture')
              let textured = false; scene.traverse(o => { if (o.isMesh && (Array.isArray(o.material) ? o.material : [o.material]).some(m => m.map)) textured = true })
              if (!textured) throw Error('wall texture missing at capture')
              faces++
            }
            return original.call(this, scene, camera)
          }
          try {
            const tour = await generatePanoramaTour([{ id: room.room.id, name: room.room.name, levelId: room.levelId, levelName: room.levelName, position: [at[0], 1.6, at[1]] }], new AbortController().signal, () => {})
            const image = await createImageBitmap(await (await fetch(tour.nodes[0].image)).blob()), size = [image.width, image.height]; image.close()
            return { faces, size }
          } finally { gl.render = original; HTMLImageElement.prototype.decode = decode }
        })
        assert.deepEqual(capture, { faces: 6, size: [2048, 1024] })
      }
      // Import into a second browser context proves portability without the original asset key.
      const importedContext = await browser.createBrowserContext(), imported = await importedContext.newPage()
      try {
        await seedEmpty(imported)
        const importErrors = await preparePage(imported)
        await imported.goto(appUrl(), { waitUntil: 'networkidle0' }); await imported.waitForSelector('.loading-veil', { hidden: true })
        await imported.evaluate(async data => (await import('/src/lib/projectPackage.ts')).importCompleteProject(data), packed)
        await ready(imported)
        assert.ok((await inspect(imported)).walls.length > 0)
        const roundtrip = JSON.parse(await imported.evaluate(async () => (await import('/src/lib/projectPackage.ts')).exportCompleteProject()))
        assert.deepEqual(roundtrip.wallTexture, JSON.parse(packed).wallTexture)
        const oversized = await imported.evaluate(() => { const c = document.createElement('canvas'); c.width = 2049; c.height = 1; return c.toDataURL('image/jpeg') })
        for (const wallTexture of [{ widthM: 0, image: roundtrip.wallTexture.image }, { widthM: 1, image: 'https://example.com/picture.jpg' }, { widthM: 1, image: 'data:image/jpeg;base64,/9j/AAAA' }, { widthM: 1, image: oversized }]) {
          const outcome = await imported.evaluate(async ({ packed, wallTexture }) => {
            const { keys } = await import('/node_modules/idb-keyval/dist/index.js'), { importCompleteProject } = await import('/src/lib/projectPackage.ts')
            const before = window.__store.getState().wallTexture, count = (await keys()).length
            try { await importCompleteProject(JSON.stringify({ ...JSON.parse(packed), wallTexture })); return false } catch { return window.__store.getState().wallTexture === before && count === (await keys()).length }
          }, { packed, wallTexture })
          assert.equal(outcome, true, 'bad texture cannot replace project or write partial assets')
        }
        await imported.evaluate(async data => { const old = JSON.parse(data); delete old.wallTexture; await (await import('/src/lib/projectPackage.ts')).importCompleteProject(JSON.stringify(old)) }, packed)
        await ready(imported); assert.equal(await ref(imported), null)
        await imported.evaluate(() => window.__store.getState().undo()); await ready(imported); assert.ok((await inspect(imported)).walls.length > 0)
        await imported.evaluate(() => { const s = window.__store.getState(); s.importProject(s.exportProject()) }); await ready(imported); assert.equal(await ref(imported), null)
        assert.deepEqual(importErrors, [])
      } finally { await importedContext.close() }
      assert.equal(aiWrites, 0); assert.deepEqual(errors, [])
      console.log(`Wall texture UI: ${viewport.width}x${viewport.height} upload, scale, materials, undo, errors, persistence, package and walkthrough passed`)
    } finally { await context.close() }
  }
} finally { await browser.close() }
