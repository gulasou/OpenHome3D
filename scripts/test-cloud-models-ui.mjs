import assert from 'node:assert/strict'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCloudAccount } from '../.local/cloud-auth/cloud-auth-sdk.mjs'
import { cloudModelService } from './fixtures/cloud-model-service.mjs'
import { startDesktopServer } from '../desktop/server.mjs'
import { launchBrowser } from './lib/browser.mjs'
import { checkOperationsPage } from './fixtures/operations-ui.mjs'
import { checkTextureEditor } from './fixtures/cloud-texture-ui.mjs'

const config = { url: 'https://offline-accounts.supabase.co', key: 'sb_publishable_offline-models' }
const password = 'offline models password', service = await cloudModelService(), originalFetch = globalThis.fetch
const output = resolve('.local/cloud-models-ui')
await mkdir(output, { recursive: true })
const accounts = []
for (const email of ['publisher@example.com', 'reader@example.com']) {
  const values = new Map()
  const account = createCloudAccount(config, { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k), remember() {} }, service.fetch)
  await account.register({ email, password }); const user = await account.verify({ email, token: '11111111' })
  accounts.push({ account, user })
}
globalThis.fetch = (url, init) => String(url).startsWith(config.url) ? service.fetch(url, init) : originalFetch(url, init)
const browser = await launchBrowser()
let desktop, published
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': 'x-supabase-api-version', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS', 'Content-Type': 'application/json', 'x-supabase-api-version': '2024-01-01' }
try {
  const dataDir = await mkdtemp(join(tmpdir(), 'home3d-models-ui-'))
  desktop = await startDesktopServer({ root: dataDir, dataDir, cloudConfig: config, cloudSdkFile: fileURLToPath(new URL('../.local/cloud-auth/cloud-auth-sdk.mjs', import.meta.url)) })
  for (const [index, mode] of ['development', 'desktop'].entries()) {
    const { account, user } = accounts[index]
    const server = await createServer({ configFile: false, root: process.cwd(), mode, cacheDir: join(output, 'cache-' + mode),
      define: { 'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(config.url), 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify(config.key) },
      plugins: [react(), { name: 'desktop-model-proxy', configureServer(vite) { vite.middlewares.use(async (req, res, next) => {
        if (req.url.startsWith('/fixture-storage/')) {
          const chunks = []; for await (const chunk of req) chunks.push(chunk)
          const reply = await service.fetch(config.url + req.url.slice('/fixture-storage'.length), {
            method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
          })
          res.writeHead(reply.status, {'Content-Type': reply.headers.get('content-type') || 'application/octet-stream'})
          res.end(Buffer.from(await reply.arrayBuffer())); return
        }
        if (!['/api/auth/','/api/models/','/api/operations/','/api/textures/'].some(prefix => req.url.startsWith(prefix))) return next()
        const chunks = []; for await (const chunk of req) chunks.push(chunk)
        const reply = await originalFetch(desktop.origin + req.url, { method: req.method, headers: { Cookie: desktop.cookie, Origin: desktop.origin, 'Content-Type': 'application/json' }, body: req.method === 'GET' ? undefined : Buffer.concat(chunks) })
        res.writeHead(reply.status, { 'Content-Type': 'application/json' }); res.end(await reply.text())
      }) } }], server: { host: '127.0.0.1', port: 0, strictPort: true } })
    const context = await browser.createBrowserContext()
    try {
      await server.listen()
      const page = await context.newPage(), errors = [], aiCalls = []
      if (mode === 'development') await page.evaluateOnNewDocument(cloud => {
        const fetch = window.fetch.bind(window)
        window.fetch = (input, init) => {
          const url = input instanceof Request ? input.url : String(input)
          if (url.startsWith(cloud + '/storage/v1/object/') && url.includes('/home3d-textures/')) {
            return fetch('/fixture-storage' + url.slice(cloud.length), init)
          }
          return fetch(input, init)
        }
      }, config.url)
      await page.setViewport({ width: 1440, height: 1000 })
      page.on('pageerror', error => errors.push(error.message))
      await page.setRequestInterception(true)
      page.on('request', request => {
        const url = new URL(request.url())
        if (request.url().startsWith(config.url)) {
          if (mode === 'desktop') { errors.push('Renderer contacted cloud directly'); return request.abort() }
          if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: cors })
          void service.fetch(request.url(), { method: request.method(), headers: request.headers(), body: request.postData() })
            .then(async reply => request.respond({ status: reply.status, headers: cors, body: await reply.text() }))
          return
        }
        if (url.pathname.startsWith('/api/ai/')) {
          if (request.method() === 'POST') aiCalls.push(url.pathname)
          return request.respond({ status: 200, body: JSON.stringify({ ok: true, codex: { available: true }, busy: false }) })
        }
        void request.continue()
      })
      await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle0' })
      await page.waitForFunction(() => !!window.__store && !!window.__three?.get().controls)
      await page.waitForSelector('.loading-veil', { hidden: true })
      const click = async (text, root = 'button') => {
        const node = await page.evaluateHandle(({ text, root }) => [...document.querySelectorAll(root)].find(n => n.textContent.includes(text)), { text, root })
        assert.ok(node.asElement(), text); await node.asElement().click(); await node.dispose()
      }
      const checkCategoryFilter = async () => {
        const cabinet = crypto.randomUUID()
        await service.sql(`insert into public.home3d_models(id,owner_id,name,category,thumbnail,object_path,byte_size,review_status)
          select $1::uuid,owner_id,'窄柜','STORAGE',thumbnail,owner_id||'/'||$1::text||'.json',byte_size,'published'
          from public.home3d_models where id=$2`, [cabinet, published.id])
        const category = 'select[aria-label="云端模型分类"]', search = 'input[aria-label="搜索云端模型"]'
        const expectCards = names => page.waitForFunction(expected => {
          const cards = [...document.querySelectorAll('.shared-model-card strong')].map(n => n.textContent).sort()
          return document.querySelector('select[aria-label="云端模型分类"]:enabled') && JSON.stringify(cards) === JSON.stringify(expected)
        }, {}, names.sort())
        assert.equal(await page.$eval(category, el => el.value), '')
        await page.select(category, 'SEATING'); await expectCards(['chair'])
        if (mode === 'development') await page.screenshot({ path: join(output, 'category-filter.png') })
        await page.select(category, 'STORAGE'); await expectCards(['窄柜'])
        await page.type(search, 'chair'); await click('搜索 / 刷新'); await expectCards([])
        assert.ok(await page.$eval('.cloud-shared-models', el => el.textContent.includes('没有找到模型')))
        await page.select(category, ''); await expectCards(['chair'])
        assert.equal(await page.$eval(search, el => el.value), 'chair')
        await page.click(search, { clickCount: 3 }); await page.keyboard.press('Backspace')
        await click('搜索 / 刷新'); await expectCards(['chair', '窄柜'])
        await service.sql('delete from public.home3d_models where id=$1', [cabinet])
        await click('搜索 / 刷新'); await expectCards(['chair'])
      }
      const uploadWithCloud = async file => {
        await click('上传模型 Upload model')
        const input = await page.$('input[accept=".glb,.gltf,.obj,.dae,.stl,.ply"]')
        await input.uploadFile(resolve(file))
        await page.waitForFunction(() => document.querySelector('.upload-panel .btn-primary') && !document.querySelector('.upload-panel .btn-primary').disabled)
        const checkbox = await page.evaluateHandle(() => [...document.querySelectorAll('.upload-panel label')].find(n => n.textContent.includes('同时上传到云端')))
        assert.equal(await checkbox.evaluate(n => n.querySelector('input').checked), false)
        await checkbox.asElement().click(); await checkbox.dispose()
        await click('添加模型 Add model', '.upload-panel button')
        await page.waitForSelector('.upload-panel', { hidden: true })
      }
      await click('添加家具 Add furniture')
      await click('云端模型库')
      await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('请先在侧栏'))
      await page.keyboard.press('Escape'); await page.waitForSelector('dialog[open]', { hidden: true })
      assert.ok(await page.$('.mb-grid'), 'Escape closes the foreground dialog and preserves the model browser')
      await page.keyboard.press('Escape'); await page.waitForSelector('.mb-grid', { hidden: true })
      if (mode === 'development') {
        await click('添加家具 Add furniture')
        await uploadWithCloud('public/models/kenney/chair.glb')
        assert.equal(await page.evaluate(() => window.__store.getState().uploads.length), 1)
        await page.waitForFunction(() => document.body.textContent.includes('已添加到本机，云端上传失败'))
        assert.equal((await accounts[0].account.models.list({ userId: accounts[0].user.id })).length, 0)
        await page.keyboard.press('Escape'); await page.waitForSelector('.mb-grid', { hidden: true })
      }
      await page.click('.account-toggle')
      await page.waitForFunction(() => !document.querySelector('dialog .btn-primary')?.disabled)
      await page.type('[aria-label="邮箱 Email"]', user.email); await page.type('[aria-label="密码 Password"]', password)
      await click('登录 Sign in', 'dialog .btn-primary')
      await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('当前账号'))
      await click('完成 Done')
      await checkTextureEditor({page,click,mode})
      await click('添加家具 Add furniture')
      if (mode === 'development') {
        await click('云端模型库')
        await page.waitForFunction(() => ![...document.querySelectorAll('dialog button')].find(n => n.textContent.includes('搜索 / 刷新'))?.disabled)
        assert.equal(await page.$('[aria-label="发布本机模型"]'), null)
        assert.equal(await page.$eval('.cloud-local-models', node => node.open), false)
        await page.click('.cloud-local-models > summary')
        assert.equal(await page.$eval('.cloud-local-models', node => node.open), true)
        await page.click('.cloud-local-models > summary')
        assert.equal(await page.$eval('.cloud-local-models', node => node.open), false)
        await page.click('.cloud-local-models > summary')
        assert.equal(await page.$$eval('.local-model-card', nodes => nodes.length), 1)
        await click('发布到云端 Publish', '.local-model-card button')
        await page.waitForSelector('.shared-model-card')
        published = (await account.models.list({ userId: user.id }))[0]
        assert.ok(published)
        await checkCategoryFilter()
        await page.screenshot({ path: join(output, 'publisher.png') })
        await click('关闭 Close', 'dialog button')
        await uploadWithCloud('public/models/kenney/chairCushion.glb')
        const extra = (await account.models.list({ userId: user.id })).find(m => m.id !== published.id)
        assert.ok(extra, 'checking upload-to-cloud publishes the new model')
        assert.equal(await page.evaluate(() => window.__store.getState().uploads.length), 2)
        await account.models.remove({ userId: user.id, id: extra.id })
        await checkOperationsPage({page,click,service,accounts,model:published,origin:server.resolvedUrls.local[0]})
      } else {
        await click('云端模型库'); await page.waitForSelector('.shared-model-card')
        assert.equal(await page.$eval('.cloud-shared-models', node => node.open), true)
        const expandedHeight = await page.$eval('.cloud-shared-models', node => node.getBoundingClientRect().height)
        await page.click('.cloud-shared-models > summary')
        await page.waitForFunction(() => !document.querySelector('.cloud-shared-models').open)
        assert.ok(await page.$eval('.cloud-shared-models', node => node.getBoundingClientRect().height) < expandedHeight)
        await page.click('.cloud-shared-models > summary')
        await page.waitForSelector('.shared-model-card', { visible: true })
        await checkCategoryFilter()
        assert.equal(await page.$$eval('.shared-model-card button', nodes => nodes.some(n => n.textContent.includes('删除'))), false)
        await click('添加到本机模型库', '.shared-model-card button')
        await page.waitForSelector('dialog[open]', { hidden: true })
        const localId = 'upload:' + published.id
        const def = await page.evaluate(id => window.__store.getState().uploads.find(m => m.id === id), localId)
        assert.equal(def.name, 'chair'); assert.equal(def.kind, 'upload')
        await page.reload({ waitUntil: 'networkidle0' })
        await page.waitForSelector('.loading-veil', { hidden: true })
        assert.ok(await page.evaluate(id => window.__store.getState().uploads.some(m => m.id === id), localId))
        await page.evaluate(() => window.__store.setState({ furniture: [] }))
        await click('添加家具 Add furniture')
        const card = await page.evaluateHandle(() => [...document.querySelectorAll('.card')].find(n => n.title === 'chair'))
        await card.asElement().click(); await card.dispose()
        await page.waitForSelector('dialog[aria-label="添加家具尺寸"]')
        await click('添加 Add', 'dialog .btn-primary')
        await page.waitForSelector('dialog[open]', { hidden: true })
        assert.ok(await page.evaluate(id => window.__store.getState().furniture.some(f => f.modelId === id), localId))
        await accounts[0].account.models.remove({ userId: accounts[0].user.id, id: published.id })
        const saved = await page.evaluate(async () => {
          const { exportCompleteProject, importCompleteProject } = await import('/src/lib/projectPackage.ts')
          const json = await exportCompleteProject(), packed = JSON.parse(json)
          await importCompleteProject(json)
          return { name: packed.models[0].def.name, data: packed.models[0].data.length, restored: window.__store.getState().uploads.some(m => m.name === 'chair') }
        })
        assert.equal(saved.name, 'chair'); assert.ok(saved.data > 100); assert.equal(saved.restored, true)
        await click('添加家具 Add furniture'); await click('云端模型库')
        await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('没有找到模型'))
        await page.screenshot({ path: join(output, 'reader-after-delete.png') })
        await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true})
        await page.keyboard.press('Escape');await page.waitForSelector('.mb-grid',{hidden:true})
        await click('反馈 / 我的工单');await page.waitForSelector('.ticket-row');await click('上传问题','.ticket-row')
        await page.waitForFunction(()=>document.querySelector('dialog[open]')?.textContent.includes('已复核'))
        await page.keyboard.press('Escape');await click('版本记录')
        await page.waitForSelector('dialog a[href="https://downloads.example.com/app.exe"]')
      }
      assert.deepEqual(errors, []); assert.deepEqual(aiCalls, [])
      console.log('Cloud models UI ' + mode + ': passed')
    } finally { await context.close(); await server.close() }
  }
} finally { await desktop?.close(); accounts.forEach(a => a.account.close()); await browser.close(); globalThis.fetch = originalFetch; await service.close() }
