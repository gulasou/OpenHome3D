import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mobileConfig, mobileGuard } from './mobile.mjs'

test('mobile startup fails closed without certificates or with a changed IP', () => {
  const root = mkdtempSync(join(tmpdir(), 'home3d-mobile-'))
  try {
    assert.throws(() => mobileConfig(root, 57261, ['192.168.1.20']), /mobile:setup/)
    const directory = join(root, '.local', 'mobile')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'config.json'), JSON.stringify({ ip: '192.168.1.20' }))
    writeFileSync(join(directory, 'cert.pem'), 'invalid certificate')
    writeFileSync(join(directory, 'key.pem'), 'invalid key')
    assert.throws(() => mobileConfig(root, 57261, ['192.168.1.21']), /地址.*已不可用/)
    assert.throws(() => mobileConfig(root, 57261, ['192.168.1.20']))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('mobile guard authenticates before AI, rejects cross-site requests, and protects private files', async () => {
  const origin = 'https://192.168.1.20:57261'
  const accessCode = '1234567890abcdef1234567890abcdef'
  const guard = mobileGuard({ origin, accessCode })
  let aiCalls = 0
  const server = createServer((req, res) => {
    guard(req, res, () => {
      aiCalls++
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true, codex: { available: true } }))
    }).catch((error) => { res.statusCode = 500; res.end(error.message) })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`
  const request = (path, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = httpRequest(url + path, { method, headers: { Host: new URL(origin).host, ...headers } }, (res) => {
      let text = ''
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: { get: (name) => {
        const value = res.headers[name]
        return Array.isArray(value) ? value[0] : value
      } }, json: async () => JSON.parse(text) }))
    })
    req.on('error', reject)
    req.end(body)
  })
  const login = (code, headers = {}) => request('/api/mobile/session', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ code }),
  })
  try {
    assert.deepEqual(await (await request('/api/mobile/session')).json(), { authorized: false })
    for (const path of ['/api/ai/status', '/api/ai/render', '/api/ai/understand', '/api/ai/render/cancel', '/api/ai/understand/cancel']) {
      const method = path.endsWith('/status') ? 'GET' : 'POST'
      assert.equal((await request(path, { method, headers: { Origin: origin } })).status, 401)
    }
    assert.equal(aiCalls, 0)
    assert.equal((await login('wrong')).status, 401)
    assert.equal((await login(accessCode, { Origin: 'https://evil.example' })).status, 403)
    assert.equal((await login(accessCode, { Origin: 'null' })).status, 403)
    assert.equal((await login(accessCode, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
    assert.equal((await request('/api/mobile/session', { method: 'POST' })).status, 403)
    assert.equal((await login(accessCode, { 'Content-Type': 'text/plain' })).status, 415)
    assert.equal((await request('/api/mobile/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{' })).status, 400)
    assert.equal((await login('x'.repeat(1500))).status, 413)
    for (const path of ['/.local/mobile/access-code.txt', '/@fs/D:/room/.local/mobile/key.pem', '/%2elocal/mobile/key.pem', '/.LOCAL/mobile/key.pem']) {
      assert.equal((await request(path)).status, 403)
    }
    assert.equal((await request('/api/mobile/session', { headers: { Host: 'evil.example' } })).status, 403)
    const response = await login(accessCode)
    assert.equal(response.status, 200)
    const setCookie = response.headers.get('set-cookie')
    for (const flag of ['__Host-home3d=', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(setCookie.includes(flag))
    assert.ok(!setCookie.includes(accessCode))
    const cookie = setCookie.split(';')[0]
    assert.deepEqual(await (await request('/api/mobile/session', { headers: { Cookie: cookie } })).json(), { authorized: true })
    assert.equal((await request('/api/ai/status', { headers: { Cookie: cookie } })).status, 200)
    assert.equal((await request('/api/ai/understand', { method: 'POST', headers: { Cookie: cookie, Origin: origin } })).status, 200)
    const before = aiCalls
    assert.equal((await request('/api/ai/understand', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.example' } })).status, 403)
    assert.equal((await request('/api/ai/render/cancel', { method: 'POST', headers: { Cookie: cookie } })).status, 403)
    assert.equal((await request('/api/ai/status', { headers: { Cookie: `${cookie}tampered` } })).status, 401)
    assert.equal(aiCalls, before)
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)) }
})

test('PWA manifest uses relative scope and correctly sized icons', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'))
  assert.equal(manifest.display, 'standalone')
  for (const field of ['start_url', 'scope', 'id']) assert.equal(manifest[field], './')
  for (const icon of manifest.icons) {
    assert.ok(!icon.src.startsWith('/'))
    const png = readFileSync(new URL(`../public/${icon.src}`, import.meta.url))
    const size = Number(icon.sizes.split('x')[0])
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
  }
  const apple = readFileSync(new URL('../public/brand/apple-touch-icon.png', import.meta.url))
  assert.equal(apple.readUInt32BE(16), 180)
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  assert.match(html, /%BASE_URL%manifest.webmanifest/)
  assert.match(html, /viewport-fit=cover/)
})

test('HTTP/2 authority is accepted, while a foreign authority is rejected', async () => {
  const origin = 'https://192.168.1.20:57261'
  const guard = mobileGuard({ origin, accessCode: 'test-only-code' })
  for (const [authority, expected] of [['192.168.1.20:57261', 200], ['evil.example', 403]]) {
    let status
    await guard({ url: '/api/mobile/session', method: 'GET', headers: { ':authority': authority } }, {
      writeHead(code) { status = code }, end() {},
    }, () => assert.fail('Session route must not reach AI'))
    assert.equal(status, expected)
  }
})
