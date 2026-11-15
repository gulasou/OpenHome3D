import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
import { startDesktopServer } from '../desktop/server.mjs'

const encryptor = {
  encrypt: value => Buffer.from(`enc:${value}`, 'utf8').toString('base64'),
  decrypt: value => Buffer.from(value, 'base64').toString('utf8').replace(/^enc:/, ''),
}
const password = 'correct horse battery'

test('desktop auth routes: cookie, origin, register/login/remember/delete', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'home3d-auth-server-'))
  const root = join(temp, 'dist')
  const dataDir = join(temp, 'data')
  mkdirSync(root)
  writeFileSync(join(root, 'index.html'), '<html>Desktop</html>')
  let apiCalls = 0
  const apiFactory = () => ({ configureServer(server) { server.middlewares.use((_req, res) => { apiCalls++; res.end('{}') }) } })
  let local = await startDesktopServer({ root, dataDir, apiFactory, encryptor })
  const raw = (path, headers = {}, method = 'GET', body) => new Promise((accept, reject) => {
    const outgoing = { ...headers }
    if (body !== undefined) outgoing['Content-Length'] = Buffer.byteLength(body)
    const req = request(`${local.origin}${path}`, { method, headers: outgoing, agent: false }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => accept({ status: res.statusCode, body: Buffer.concat(chunks).toString(), headers: res.headers }))
    })
    req.on('error', reject)
    req.end(body)
  })
  const cookie = { Cookie: local.cookie, 'Content-Type': 'application/json' }
  try {
    assert.equal((await raw('/api/auth/status')).status, 401)
    assert.equal((await raw('/api/auth/status', { Cookie: 'wrong=1' })).status, 401)
    assert.equal((await raw('/api/auth/status', { ...cookie, Origin: 'https://evil.test' })).status, 403)
    assert.equal((await raw('/api/auth/register', { Cookie: local.cookie, 'Content-Type': 'text/plain' }, 'POST', '{}')).status, 415)
    const empty = await raw('/api/auth/status', cookie)
    assert.equal(empty.status, 200)
    assert.deepEqual(JSON.parse(empty.body), { ok: true, user: null })

    const registered = await raw('/api/auth/register', cookie, 'POST', JSON.stringify({ email: 'Owner@Example.com', password, nickname: '小屋主', remember: true }))
    assert.equal(registered.status, 200)
    const user = JSON.parse(registered.body).user
    assert.equal(user.email, 'owner@example.com')
    assert.equal(user.nickname, '小屋主')
    assert.equal((await raw('/api/auth/register', cookie, 'POST', JSON.stringify({ email: 'owner@example.com', password }))).status, 409)
    assert.equal((await raw('/api/auth/status', cookie)).status, 200)
    assert.equal(JSON.parse((await raw('/api/auth/status', cookie)).body).user.nickname, '小屋主')
    assert.equal(apiCalls, 0, 'auth routes must not reach the AI middleware')

    assert.equal((await raw('/api/auth/logout', cookie, 'POST', '{}')).status, 200)
    assert.equal(JSON.parse((await raw('/api/auth/status', cookie)).body).user, null)
    assert.equal((await raw('/api/auth/login', cookie, 'POST', JSON.stringify({ email: 'owner@example.com', password: 'wrong pass', remember: true }))).status, 401)
    assert.equal((await raw('/api/auth/login', cookie, 'POST', JSON.stringify({ email: 'owner@example.com', password, remember: true }))).status, 200)
    const updated = await raw('/api/auth/profile', cookie, 'PATCH', JSON.stringify({ nickname: '新昵称' }))
    assert.equal(JSON.parse(updated.body).user.nickname, '新昵称')
    const stored = readFileSync(join(dataDir, 'accounts.json'), 'utf8')
    assert.doesNotMatch(stored, /correct horse battery/)
    assert.doesNotMatch(stored, /"token":/)

    const oldPort = JSON.parse(readFileSync(join(dataDir, 'port.json'), 'utf8')).port
    await local.close()
    local = await startDesktopServer({ root, dataDir, apiFactory, encryptor })
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'port.json'), 'utf8')).port, oldPort)
    const restored = await raw('/api/auth/status', { Cookie: local.cookie, 'Content-Type': 'application/json' })
    assert.equal(JSON.parse(restored.body).user.nickname, '新昵称', 'remembered session restores after restart')
    const wrongDelete = await raw('/api/auth/account', { Cookie: local.cookie, 'Content-Type': 'application/json' }, 'DELETE', JSON.stringify({ password: 'wrong pass' }))
    assert.equal(wrongDelete.status, 401, wrongDelete.body)
    assert.equal((await raw('/api/auth/account', { Cookie: local.cookie, 'Content-Type': 'application/json' }, 'DELETE', JSON.stringify({ password }))).status, 200)
    assert.equal(JSON.parse((await raw('/api/auth/status', { Cookie: local.cookie, 'Content-Type': 'application/json' })).body).user, null)
  } finally { await local.close() }
})
