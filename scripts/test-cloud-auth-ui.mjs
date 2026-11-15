/** Chrome simulates web and desktop rendering; desktop requests reach the real protected local adapter. */
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser } from './lib/browser.mjs'
import { startDesktopServer } from '../desktop/server.mjs'
import { cloudProjectService } from './fixtures/cloud-project-service.mjs'
import { exerciseCloudProjects } from './fixtures/cloud-project-ui.mjs'

const config = { url: 'https://offline-accounts.supabase.co', key: 'sb_publishable_offline-test-public-key' }
const password = 'offline test password 123', newPassword = 'updated offline password 234', email = 'ui-owner@example.com'
const output = resolve('.local/account-ui')
await mkdir(output, { recursive: true })
const service = cloudProjectService(), nativeFetch = globalThis.fetch
globalThis.fetch = (input, init) => String(input).startsWith(config.url) ? service.fetch(input, init) : nativeFetch(input, init)
const browser = await launchBrowser()
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': 'x-supabase-api-version', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS', 'Content-Type': 'application/json' }
let desktop
try {
  const dataDir = await mkdtemp(join(tmpdir(), 'home3d-account-ui-'))
  desktop = await startDesktopServer({ root: dataDir, dataDir, cloudConfig: config,
    cloudSdkFile: fileURLToPath(new URL('../.local/cloud-auth/cloud-auth-sdk.mjs', import.meta.url)),
    encryptor: { encrypt: text => Buffer.from(text).toString('base64'), decrypt: text => Buffer.from(text,'base64').toString() } })
  for (const mode of ['development', 'desktop']) {
    const server = await createServer({ configFile: false, root: process.cwd(), mode, cacheDir: join(output, `cache-${mode}`),
      define: { 'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(config.url), 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify(config.key) },
      plugins: [react(), { name: 'desktop-test-forward', configureServer(server) {
        server.middlewares.use(async (req,res,next) => {
          if (!req.url.startsWith('/api/auth/') && !req.url.startsWith('/api/projects/')) return next()
          const chunks = []; for await (const chunk of req) chunks.push(chunk)
          const reply = await nativeFetch(desktop.origin + req.url, { method: req.method,
            headers: { Cookie: desktop.cookie, Origin: desktop.origin, 'Content-Type': 'application/json' },
            body: req.method === 'GET' ? undefined : Buffer.concat(chunks) })
          res.writeHead(reply.status, { 'Content-Type': 'application/json' }); res.end(await reply.text())
        })
      } }], server: { host: '127.0.0.1', port: 0, strictPort: true } })
    let context
    try {
      await server.listen()
      context = await browser.createBrowserContext()
      const page = await context.newPage(), errors = []
      await page.setViewport({ width: 1440, height: 1000 })
      page.on('pageerror', error => errors.push(String(error)))
      await page.setRequestInterception(true)
      page.on('request', request => {
        const address = new URL(request.url())
        if (request.url().startsWith(config.url)) {
          if (mode === 'desktop') { errors.push('Desktop renderer attempted direct cloud access'); return request.abort() }
          if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: cors })
          void service.fetch(request.url(), { method: request.method(), headers: request.headers(), body: request.postData() }).then(async reply => {
            await request.respond({ status: reply.status, headers: { ...cors, 'x-supabase-api-version': '2024-01-01' }, body: await reply.text() })
          })
          return
        }
        if (address.pathname.startsWith('/api/ai/')) return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, codex: { available: true }, busy: false }) })
        void request.continue()
      })
      await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle0' })
      console.log(`Account UI ${mode}: page loaded`)
      await page.waitForFunction(() => !!window.__store && !!window.__three?.get().controls)
      await page.waitForSelector('.loading-veil', { hidden: true, timeout: 30_000 })
      await page.evaluate(() => window.__store.getState().setSeed('account-ui-stable'))
      const scene = await page.evaluate(() => JSON.stringify({ home: window.__store.getState().home, furniture: window.__store.getState().furniture }))
      const button = async text => {
        const handle = await page.evaluateHandle(text => {
          const matches = [...document.querySelectorAll('dialog[open] button')].filter(node => node.textContent.includes(text))
          return matches.find(node => node.classList.contains('btn-primary')) ?? matches[0]
        }, text)
        assert.ok(handle.asElement(), `Missing button ${text}`); await handle.asElement().click(); await handle.dispose()
      }
      const field = async (label, value) => { const selector = `[aria-label="${label}"]`; await page.$eval(selector, node => node.value = ''); await page.type(selector, value) }
      const textVisible = text => page.waitForFunction(text => document.querySelector('dialog[open]')?.textContent.includes(text), {}, text).catch(async error => {
        console.error('Expected dialog text:', text, await page.$eval('dialog[open]', node => node.textContent)); throw error
      })
      await page.click('.account-toggle')
      await page.waitForFunction(() => !document.querySelector('dialog[open] .btn-primary')?.disabled)
      console.log(`Account UI ${mode}: account dialog ready`)
      await field('邮箱 Email', email)
      if (mode === 'development') {
        await button('注册 Register'); await field('密码 Password', password); await field('确认密码 Confirm password', password); await field('昵称 Nickname', '跨端设计师')
        await button('注册 Register'); await textVisible('请查收注册验证码')
        console.log(`Account UI ${mode}: registration pending verification`)
        assert.equal(await page.$eval('dialog[open] button.btn-ghost:disabled', node => node.textContent.includes('秒后可重发')), true)
        await field('邮件验证码 Code', '00000000'); await button('验证邮箱 Verify email'); await textVisible('验证码错误')
        await field('邮件验证码 Code', '11111111')
        assert.equal(await page.$eval('[aria-label="邮件验证码 Code"]', node => node.value), '11111111', 'all eight digits reach the form')
        await button('验证邮箱 Verify email'); await textVisible('当前账号')
        await page.reload({ waitUntil: 'networkidle0' }); await page.click('.account-toggle'); await textVisible('当前账号')
        await field('昵称 Nickname', '云端昵称'); await button('保存昵称 Save')
        await page.waitForFunction(() => document.querySelector('.account-toggle')?.textContent.includes('云端昵称'))
      } else {
        await field('密码 Password', password); await button('登录 Sign in'); await textVisible('当前账号')
        assert.match(await page.$eval('.account-toggle', node => node.textContent), /云端昵称/)
        assert.equal(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes('private-refresh')), false, 'desktop renderer must not store tokens')
      }
      await page.screenshot({ path: join(output, `${mode}-account.png`) })
      await button('完成 Done')
      await exerciseCloudProjects(page, service, mode, output)
      await page.click('.account-toggle'); await textVisible('当前账号')
      await button('退出登录 Sign out'); await textVisible('忘记密码')
      await field('邮箱 Email', email); await field('密码 Password', 'different unused password'); await button('登录 Sign in'); await textVisible('重复注册不会修改原密码')
      await button('注册 Register'); await field('密码 Password', 'different unused password'); await field('确认密码 Confirm password', 'different unused password')
      await button('注册 Register'); await textVisible('注册请求已提交')
      assert.match(await page.$eval('dialog[open]', node => node.textContent), /若已经注册，请登录或找回密码/)
      await button('收不到验证码？找回密码'); await field('邮箱 Email', email)
      const normalFetch = service.fetch
      service.fetch = (input, init) => String(input).includes('/auth/v1/recover')
        ? Promise.resolve(new Response(JSON.stringify({ code: 'unexpected_failure', msg: 'private SMTP credentials' }), { status: 500, headers: { 'x-supabase-api-version': '2024-01-01' } }))
        : normalFetch(input, init)
      try {
        await button('找回密码 Recover'); await textVisible('HTTP 500 / unexpected_failure')
        const message = await page.$eval('dialog[open]', node => node.textContent)
        assert.match(message, /SMTP/); assert.doesNotMatch(message, /private SMTP credentials/)
      } finally { service.fetch = normalFetch }
      await button('找回密码 Recover'); await textVisible('验证恢复码')
      await field('邮件验证码 Code', mode === 'development' ? '22222222' : '00000000')
      await button('验证恢复码 Verify code')
      if (mode === 'development') {
        await textVisible('设置新密码'); assert.doesNotMatch(await page.$eval('dialog[open]', node => node.textContent), /当前账号/)
        await field('密码 Password', newPassword); await field('确认密码 Confirm password', newPassword); await button('设置新密码 Reset password'); await textVisible('密码已重置')
        await field('密码 Password', newPassword)
        await page.click('dialog[open] label.cbx')
        await button('登录 Sign in'); await textVisible('当前账号')
        assert.equal(await page.evaluate(() => JSON.stringify({ ...localStorage }).includes('private-refresh')), false, 'temporary web login must not use persistent storage')
        assert.equal(await page.evaluate(() => JSON.stringify({ ...sessionStorage }).includes('private-refresh')), true)
        await button('退出登录 Sign out'); await textVisible('忘记密码')
        // Restore the fixture password for the next device, without another mail request.
        service.users.get(email).password = password
      } else await textVisible('验证码错误')
      await button('返回登录 Back').catch(() => {})
      await button('取消 Cancel')
      await page.click('.ai-btn'); await page.waitForFunction(() => !document.querySelector('.ai-panel .btn-primary')?.disabled)
      assert.equal(await page.evaluate(() => JSON.stringify({ home: window.__store.getState().home, furniture: window.__store.getState().furniture })), scene)
      assert.deepEqual(errors, [])
      console.log(`Account UI ${mode}: optional login, verification/recovery, shared profile, storage isolation and unchanged scene passed`)
    } finally { await context?.close(); await server.close() }
  }
} finally { await desktop?.close(); await browser.close(); globalThis.fetch = nativeFetch }
