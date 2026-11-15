/** Exercise the packaged Windows executable with an isolated profile and fake Codex. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import puppeteer from 'puppeteer-core'

const dataDir = mkdtempSync(join(tmpdir(), 'home3d-desktop-ui-'))
mkdirSync(resolve('.local/desktop-check'), { recursive: true })
const evidence = mkdtempSync(resolve('.local/desktop-check/run-'))
const mock = join(dataDir, 'codex-mock.mjs')
writeFileSync(mock, readFileSync(new URL('./fixtures/ai-mock-codex.mjs', import.meta.url)))
writeFileSync(join(dataDir, 'config.json'), '{}')
writeFileSync(join(dataDir, 'events.jsonl'), '')
const executable = resolve(process.env.DESKTOP_EXE || 'release/win-unpacked/OpenHome3D.exe')
const env = { ...process.env, HOME3D_DESKTOP_DATA_DIR: dataDir, HOME3D_CODEX_BIN: mock,
  CODEX_HOME: join(dataDir, 'codex'), HOME3D_AI_MOCK: dataDir, DEEPSEEK_API_KEY: '', DASHSCOPE_API_KEY: '' }
delete env.ELECTRON_RUN_AS_NODE
let child
let browser
let diagnostic = ''
async function open() {
  child = spawn(executable, ['--remote-debugging-port=0'], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  const endpoint = await new Promise((accept, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error(`Desktop debug endpoint timed out: ${output.slice(-1500)}`)), 30000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Desktop exited ${code}: ${output.slice(-1500)}`)) })
    child.stderr.on('data', chunk => {
      output += chunk.toString()
      diagnostic = output
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) { clearTimeout(timer); accept(match[1]) }
    })
  })
  browser = await puppeteer.connect({ browserWSEndpoint: endpoint, defaultViewport: null })
  let page
  for (let i = 0; i < 100; i++) {
    page = (await browser.pages()).find(p => p.url().startsWith('http://127.0.0.1:'))
    if (page) break
    await delay(100)
  }
  assert.ok(page, `desktop window must load its local page; pages=${JSON.stringify((await browser.pages()).map(p => p.url()))}; stderr=${diagnostic.slice(-2500)}`)
  await page.waitForSelector('.loading-veil', { hidden: true, timeout: 45000 })
  await page.waitForSelector('canvas')
  return page
}
async function close() {
  const exit = once(child, 'exit')
  const fallback = setTimeout(() => child.kill(), 10000)
  try {
    for (const page of await browser.pages()) await page.close()
    browser.disconnect()
    await exit
  } finally { clearTimeout(fallback) }
}
async function openAccount(page) {
  await page.evaluate(() => document.querySelector('.account-toggle').click())
  await page.waitForSelector('dialog[data-modal]')
}
try {
  let page = await open()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true, timeout: 45000 })
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined')
  const status = await page.evaluate(() => fetch('/api/ai/status').then(r => r.json()))
  assert.equal(status.codex.available, true, `packaged Electron must run the Codex JS launcher as Node: ${status.codex.reason}`)
  assert.equal(status.wan.available, false)
  assert.equal(status.deepseek.available, false)
  await page.click('.ai-btn')
  await page.waitForSelector('.ai-panel')
  assert.equal(await page.$eval('select[aria-label="渲染模型"]', el => el.disabled), false)
  await page.screenshot({ path: join(evidence, 'desktop-ai.png') })
  // Closing the AI dialog returns to the editor; no paid generation is triggered.
  await page.keyboard.press('Escape')
  await page.waitForSelector('.ai-panel', { hidden: true })
  const cdp = await page.createCDPSession()
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: evidence })
  await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.includes('保存工程')).click())
  let filename
  for (let i = 0; i < 200; i++) {
    filename = readdirSync(evidence).find(file => file.endsWith('.home3d'))
    if (filename) break
    await delay(50)
  }
  assert.ok(filename, 'packaged app saves a complete project')
  const project = JSON.parse(readFileSync(join(evidence, filename), 'utf8'))
  assert.equal(project.format, 'home3d-cartoon')
  assert.ok(project.scene.furniture.length > 0)
  const before = await page.evaluate(() => localStorage.getItem('openhome3d'))
  project.scene.wallColor = '#6fa8dc'
  const importFile = join(evidence, 'roundtrip.home3d')
  writeFileSync(importFile, JSON.stringify(project))
  await (await page.$('.project-files input[type="file"]')).uploadFile(importFile)
  await page.waitForSelector('[data-modal] .btn-primary')
  assert.equal(await page.evaluate(() => localStorage.getItem('openhome3d')), before, 'file selection must wait for confirmation')
  await page.click('[data-modal] .btn-primary')
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('openhome3d'))?.state.wallColor === '#6fa8dc')
  const originalUrl = page.url()
  const stored = await page.evaluate(() => localStorage.getItem('openhome3d'))
  assert.ok(stored)
  await page.screenshot({ path: join(evidence, 'desktop-editor.png') })
  await close()
  page = await open()
  assert.equal(page.url(), originalUrl, 'desktop origin remains stable after restart')
  assert.equal(await page.evaluate(() => localStorage.getItem('openhome3d')), stored, 'project state survives restart')

  // Optional local email account: register, restart, and delete through the real UI.
  await openAccount(page)
  await page.evaluate(() => document.querySelectorAll('[role=tab]')[1].click())
  await page.waitForFunction(() => document.querySelectorAll('dialog input[type=password]').length === 2)
  const accountInputs = await page.$$('dialog input')
  await accountInputs[0].type('desktop-smoke@example.com')
  const accountPasswords = await page.$$('dialog input[type=password]')
  await accountPasswords[0].type('correct horse battery')
  await accountPasswords[1].type('correct horse battery')
  const nicknameInput = await page.$('dialog input:not([type])')
  assert.ok(nicknameInput, 'registration exposes an optional nickname field')
  await nicknameInput.type('SmokeUser')
  await page.evaluate(() => document.querySelector('dialog .btn-primary').click())
  await page.waitForFunction(() => document.querySelector('.account-toggle strong')?.textContent.includes('SmokeUser'))
  await page.evaluate(() => document.querySelector('dialog .btn-primary').click())
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true, timeout: 45000 })
  await page.waitForFunction(() => document.querySelector('.account-toggle strong')?.textContent.includes('SmokeUser'))
  assert.equal((await page.evaluate(() => fetch('/api/auth/status').then(r => r.json()))).user.email, 'desktop-smoke@example.com')
  await openAccount(page)
  await page.evaluate(() => document.querySelectorAll('dialog .btn-ghost')[1].click())
  await page.waitForSelector('dialog input[type=password]')
  await page.type('dialog input[type=password]', 'correct horse battery')
  await page.evaluate(() => document.querySelector('dialog .btn-primary').click())
  await page.waitForFunction(() => !document.querySelector('.account-toggle strong')?.textContent.includes('SmokeUser'))
  await page.screenshot({ path: join(evidence, 'desktop-account.png') })

  assert.deepEqual(errors, [])
  const events = readFileSync(join(dataDir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  assert.ok(events.some(e => e.type === 'version'))
  assert.ok(events.some(e => e.type === 'login'))
  assert.ok(!events.some(e => e.type === 'exec'), 'smoke check must not request real generation')
  console.log('Packaged desktop OK: loaded 3D models, sandbox, AI status/controls, project save/open confirmation, stable origin and restart persistence; no real AI calls.')
} finally {
  if (child?.exitCode === null && child?.signalCode === null) {
    if (browser) await close()
    else child.kill()
  }
}
