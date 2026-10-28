import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const fixture = JSON.parse(await readFile(new URL('./fixtures/plan-precision.json', import.meta.url), 'utf8'))
const output = '.local/wall-color-ui'
await mkdir(output, { recursive: true })
const browser = await launchBrowser()
const picker = '[aria-label="墙体颜色 Wall color"]'
const paint = (page, color) => page.$eval(picker, (input, color) => {
  input.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, color)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.blur()
}, color)
const meshes = page => page.evaluate(() => {
  const scene = window.__three.get().scene
  const group = scene.getObjectByName('editor-level') ?? scene.children.find(o => o.name.startsWith('panorama-level:'))
  const result = []
  group?.traverse(o => {
    const material = Array.isArray(o.material) ? o.material[0] : o.material
    if (o.isMesh && material.color) result.push({ id: o.uuid, geometry: o.geometry.uuid, color: material.color.getHexString() })
  })
  return result
})
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844, isMobile: true, hasTouch: true }, { width: 844, height: 390, isMobile: true, hasTouch: true }].filter(v => !process.env.DESKTOP_ONLY || !v.isMobile)) {
    const context = await browser.createBrowserContext(), page = await context.newPage()
    try {
      await page.setViewport(viewport)
      let aiWrites = 0
      const errors = await preparePage(page, request => {
        if (request.method() !== 'GET') aiWrites++
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, codex: { available: true }, busy: false }) })
      })
      await page.goto(appUrl(), { waitUntil: 'networkidle0' })
      await page.waitForSelector('.loading-veil', { hidden: true })
      for (const architectural of [false, true]) {
        await page.evaluate(async ({ architectural, fixture }) => {
          const s = window.__store.getState()
          const home = architectural ? (await import('/src/gen/importPlan.ts')).planJsonToHome(fixture).home : {
            rooms: [{ id: 'r1', name: '客厅', type: 'living', rect: { x: 0, z: 0, w: 6, d: 6 }, partitionHeight: 1.2, salt: 0 }], openings: [],
          }
          if (architectural) s.importHome(home, undefined, [])
          else window.__store.setState({ home, furniture: [], activeRoomId: 'r1' })
          s.setStructure({ wallColor: '#FFF3DC' })
        }, { architectural, fixture })
        await page.waitForFunction(architectural => !!window.__three.get().scene.getObjectByName('editor-level') && (!!window.__store.getState().home.architecture === architectural), {}, architectural)
        await new Promise(resolve => setTimeout(resolve, 200))
        const before = await meshes(page)
        const layout = await page.evaluate(() => JSON.stringify([window.__store.getState().home, window.__store.getState().furniture]))
        await page.click('button[title="显示 Display"]')
        await page.waitForSelector(picker)
        const bounds = await page.$eval('.display-pop', n => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, height: n.querySelector('input').getBoundingClientRect().height } })
        assert.ok(bounds.left >= 0 && bounds.right <= viewport.width && bounds.bottom <= viewport.height)
        assert.ok(bounds.height >= 44)
        await paint(page, '#6fa8dc')
        await page.waitForFunction(() => window.__store.getState().wallColor === '#6fa8dc')
        await page.waitForFunction(() => { let found = false; window.__three.get().scene.traverse(o => { const m = Array.isArray(o.material) ? o.material[0] : o.material; if (o.isMesh && m.color?.getHexString() === '6fa8dc') found = true }); return found })
        const after = await meshes(page)
        assert.deepEqual(after.map(({ id, geometry }) => [id, geometry]), before.map(({ id, geometry }) => [id, geometry]), 'paint preserves meshes and geometry')
        const changed = after.filter((m, i) => m.color !== before[i].color)
        assert.ok(changed.length > 0)
        assert.ok(changed.every(m => m.color === '6fa8dc' && before.find(b => b.id === m.id).color === 'fff3dc'))
        if (!architectural) assert.equal(changed.length, 5, 'four ordinary walls and one partition change')
        assert.equal(await page.evaluate(() => JSON.stringify([window.__store.getState().home, window.__store.getState().furniture])), layout)
        await page.screenshot({ path: `${output}/${architectural ? 'architectural' : 'ordinary'}-${viewport.width}.png` })
        await page.click('.wall-color-reset')
        assert.equal(await page.$eval(picker, n => n.value), '#fff3dc')
        await page.keyboard.press('Escape')
        await page.click('.topbar button[title*="Undo"]')
        assert.equal(await page.evaluate(() => window.__store.getState().wallColor), '#6fa8dc')
        // Both walkthrough and panorama capture share these same wall materials.
        const walk = await page.evaluateHandle(() => [...document.querySelectorAll('.topbar button')].find(n => n.textContent.includes('自由漫游')))
        await walk.asElement().click(); await walk.dispose()
        await page.waitForFunction(() => !!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition, { timeout: 60000 })
        assert.ok((await meshes(page)).some(m => m.color === '6fa8dc'), 'walkthrough retains paint')
        await page.keyboard.press('Escape')
        await page.waitForSelector('dialog[open]', { hidden: true })
      }
      await page.reload({ waitUntil: 'networkidle0' })
      assert.equal(await page.evaluate(() => window.__store.getState().wallColor), '#6fa8dc')
      assert.equal(aiWrites, 0)
      assert.deepEqual(errors, [])
      console.log(`Wall colour UI: ${viewport.width}x${viewport.height} picker, walls/partitions, geometry, reset/undo, walkthrough and reload passed`)
    } finally { await context.close() }
  }
} finally { await browser.close() }
