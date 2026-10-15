import assert from 'node:assert/strict'
import { readFileSync, mkdirSync } from 'node:fs'
import { get } from 'node:https'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'
import { preparePage } from './lib/browser.mjs'

const directory = join(process.cwd(), '.local', 'mobile')
const { ip } = JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8'))
const port = Number(readFileSync('.port', 'utf8').trim())
const url = `https://${ip}:${port}/`
const accessCode = readFileSync(join(directory, 'access-code.txt'), 'utf8').trim()
// Validate TLS against the public CA; browser simulation cannot prove phone trust-store setup.
await new Promise((resolve, reject) => {
  get(url, { ca: readFileSync(join(directory, 'phone-rootCA.crt')) }, (response) => {
    response.resume()
    assert.equal(response.statusCode, 200)
    response.on('end', resolve)
  }).on('error', reject)
})
const output = join(process.cwd(), '.local', 'mobile-pwa-check')
mkdirSync(output, { recursive: true })
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  acceptInsecureCerts: true,
  args: ['--hide-scrollbars', '--mute-audio'],
})
try {
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    let errors = []
    try {
      await page.setViewport({ ...viewport, isMobile: true, hasTouch: true })
      errors = await preparePage(page)
      await page.goto(url, { waitUntil: 'networkidle0' })
      await page.waitForSelector('#mobile-code')
      await page.waitForFunction(() => !document.querySelector('.mobile-access button').disabled)
      assert.equal(await page.$('.app'), null, 'editor waits for authentication')
      await page.type('#mobile-code', 'wrong')
      await page.click('.mobile-access button')
      await page.waitForSelector('[role="alert"]')
      assert.match(await page.$eval('[role="alert"]', (el) => el.textContent), /访问码不正确/)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      await page.screenshot({ path: join(output, `login-${viewport.width}.png`) })
      await page.$eval('#mobile-code', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })) })
      await page.click('#mobile-code', { clickCount: 3 })
      await page.keyboard.press('Backspace')
      await page.type('#mobile-code', accessCode)
      await page.click('.mobile-access button')
      await page.waitForSelector('.app')
      await page.waitForFunction(() => window.__store && window.__three)
      assert.ok(await page.$eval('.sidebar', (el) => el.getBoundingClientRect().width < 1), 'portrait and landscape phones start with the drawer closed')
      assert.ok(await page.$eval('.cam-bar .icon-btn', (el) => el.getBoundingClientRect().width >= 44), 'camera controls have touch-sized targets')
      const cookie = (await context.cookies()).find((item) => item.name === '__Host-home3d')
      assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Strict')
      assert.equal(await page.evaluate(() => document.cookie.includes('__Host-home3d')), false)
      assert.equal(await page.evaluate(() => localStorage.getItem('accessCode')), null)
      const session = await page.target().createCDPSession()
      const manifest = await session.send('Page.getAppManifest')
      assert.deepEqual(manifest.errors, [])
      assert.equal(JSON.parse(manifest.data).display, 'standalone')
      await page.reload({ waitUntil: 'networkidle0' })
      await page.waitForSelector('.app')
      assert.equal(await page.$('#mobile-code'), null, 'session survives reload')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      await page.screenshot({ path: join(output, `editor-${viewport.width}.png`) })
      const unexpected = errors.filter((error) => !error.includes('401'))
      assert.deepEqual(unexpected, [])
      console.log(`mobile ${viewport.width}x${viewport.height}: TLS, access gate, cookie, reload and manifest passed (AI mocked)`)
    } catch (error) {
      console.error({ viewport, errors, title: await page.title() })
      await page.screenshot({ path: join(output, `failure-${viewport.width}.png`) }).catch(() => {})
      throw error
    } finally { await context.close() }
  }
} finally { await browser.close() }
