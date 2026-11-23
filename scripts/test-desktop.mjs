import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
import { startDesktopServer } from '../desktop/server.mjs'

test('desktop server: private API, safe files, no personal API keys, persistent origin', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'home3d-desktop-'))
  const root = join(temp, 'dist')
  const dataDir = join(temp, 'data')
  mkdirSync(root)
  writeFileSync(join(root, 'index.html'), '<html>Desktop</html>')
  writeFileSync(join(root, 'model.glb'), 'model bytes')
  writeFileSync(join(root, '.env'), 'PRIVATE')
  writeFileSync(join(temp, 'private.txt'), 'PRIVATE')
  let requests = 0
  const apiFactory = options => ({ configureServer(server) {
    server.middlewares.use((req, res) => {
      requests++
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true, configured: !!options.wanApiKey, model: options.deepseekModel }))
    })
  } })
  let local = await startDesktopServer({ root, dataDir, apiFactory })
  const origin = local.origin
  const port = JSON.parse(readFileSync(join(dataDir, 'port.json'), 'utf8')).port
  const raw = (path, headers = {}, method = 'GET') => new Promise((accept, reject) => {
    const req = request(`${local.origin}${path}`, { method, headers, agent: false }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => accept({ status: res.statusCode, body: Buffer.concat(chunks).toString(), headers: res.headers }))
    })
    req.on('error', reject)
    req.end()
  })
  try {
    const index = await raw('/')
    assert.equal(index.status, 200)
    assert.match(index.headers['content-type'], /text\/html/)
    assert.equal((await raw('/model.glb')).body, 'model bytes')
    for (const path of ['/.env', '/../private.txt', '/%2e%2e%5cprivate.txt', '/desktop/main.mjs', '/ai.env', '/api/ai/status']) {
      assert.ok([401, 404].includes((await raw(path)).status), path)
    }
    const cookie = { Cookie: local.cookie, 'Content-Type': 'application/json' }
    assert.equal((await raw('/api/ai/status', { ...cookie, Host: 'evil.test' })).status, 403)
    assert.equal((await raw('/api/ai/render', { ...cookie, Origin: 'https://evil.test' }, 'POST')).status, 403)
    assert.equal((await raw('/api/ai/render', { ...cookie, 'Sec-Fetch-Site': 'cross-site' }, 'POST')).status, 403)
    assert.equal((await raw('/api/ai/render', { ...cookie, 'Content-Type': 'text/plain' }, 'POST')).status, 415)
    assert.equal(requests, 0, 'rejected requests must not reach AI')
    assert.equal(JSON.parse((await raw('/api/ai/status', cookie)).body).configured, false)
    const legacyFile = join(dataDir, 'ai.env')
    assert.equal(existsSync(legacyFile), false)
    writeFileSync(legacyFile, 'DASHSCOPE_API_KEY=test-only\nDEEPSEEK_MODEL=test-model\n')
    assert.deepEqual(JSON.parse((await raw('/api/ai/status', cookie)).body), { ok: true, configured: false })
    await assert.rejects(startDesktopServer({ root, dataDir, apiFactory }), { code: 'EADDRINUSE' })
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'port.json'), 'utf8')).port, port)
    const oldCookie = local.cookie
    await local.close()
    local = await startDesktopServer({ root, dataDir, apiFactory })
    assert.equal(local.origin, origin)
    assert.notEqual(local.cookie, oldCookie)
    assert.equal((await raw('/api/ai/status', { Cookie: oldCookie })).status, 401)
    assert.equal((await raw('/api/ai/status', { Cookie: local.cookie })).status, 200)
  } finally { await local.close() }
})
