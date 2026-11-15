import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCloudAccount, validateCloudConfig } from '../.local/cloud-auth/cloud-auth-sdk.mjs'
import { desktopAccountStorage } from '../desktop/cloud-auth.mjs'
import { startDesktopServer } from '../desktop/server.mjs'
import { accountService } from './fixtures/account-service.mjs'

const config = { url: 'https://offline-accounts.supabase.co', key: 'sb_publishable_offline-test-public-key' }
const password = 'test password for offline checks'
const memory = () => {
  const values = new Map()
  return { getItem: key => values.get(key) ?? null, setItem: (key,value) => values.set(key,value), removeItem: key => values.delete(key), remember() {}, values }
}
const email = 'owner@example.com'
const encryptor = { encrypt: value => Buffer.from(value).toString('base64'), decrypt: value => Buffer.from(value,'base64').toString() }

test('config rejects secrets, partial config and unsafe addresses before publication', () => {
  validateCloudConfig(config)
  const jwt = role => `e30.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.sig`
  validateCloudConfig({ ...config, key: jwt('anon') })
  for (const patch of [{ url: '' }, { key: '' }, { key: 'sb_secret_never-publish' }, { key: jwt('service_role') },
    { url: 'http://localhost' }, { url: 'https://user:password@host.test' }, { url: config.url + '/path' }]) {
    assert.throws(() => validateCloudConfig({ ...config, ...patch }), /配置无效/)
  }
})

test('register → verify → login on two devices, profile, reset and error isolation', async () => {
  const service = accountService(), storage = memory(), otherStorage = memory()
  const one = createCloudAccount(config, storage, service.fetch), two = createCloudAccount(config, otherStorage, service.fetch)
  try {
    await one.init(); await two.init()
    assert.deepEqual(await one.status(), { provider: 'cloud', user: null })
    await assert.rejects(one.register({ email: 'invalid', password }), /有效邮箱/)
    await assert.rejects(one.register({ email, password: 'short' }), /8–128/)
    assert.deepEqual(await one.register({ email: ' OWNER@Example.com ', password, nickname: '设计师' }), { user: null, verificationRequired: true })
    await assert.rejects(one.login({ email, password }), error => error.code === 'email_not_confirmed')
    assert.equal((await one.status()).user, null)
    await assert.rejects(one.verify({ email, token: '222222' }), /验证码/)
    assert.equal((await one.status()).user, null)
    const first = await one.verify({ email, token: '111111', remember: true })
    assert.equal(first.nickname, '设计师')
    await assert.rejects(one.verify({ email, token: '111111' }), /验证码/)
    assert.equal((await two.login({ email, password, remember: false })).id, first.id)
    await one.updateNickname({ nickname: '新昵称' })
    assert.equal((await two.status()).user.nickname, '新昵称')
    await one.logout()
    assert.equal((await one.status()).user, null)
    assert.equal((await two.status()).user.id, first.id, 'logout affects this device only')
    service.sessions.clear()
    assert.equal((await two.status()).user, null, 'a revoked session returns to anonymous state')
    await assert.rejects(one.login({ email, password: 'wrong password' }), /邮箱或密码错误/)
    await one.resend({ email })
    service.setRateLimit(true)
    await assert.rejects(one.resend({ email }), /过于频繁/)
    service.setRateLimit(false)
    await assert.rejects(one.resetPassword({ password: 'new password 123' }), /先验证/)
    await one.recover({ email })
    await assert.rejects(one.verifyRecovery({ email, token: '111111' }), /验证码/)
    await one.verifyRecovery({ email, token: '222222' })
    assert.equal((await one.status()).user, null, 'recovery verification never logs the main client in')
    await one.resetPassword({ password: 'new password 123' })
    await assert.rejects(one.resetPassword({ password }), /先验证/)
    await assert.rejects(one.verifyRecovery({ email, token: '222222' }), /验证码/)
    await assert.rejects(one.login({ email, password }), /邮箱或密码错误/)
    await one.login({ email, password: 'new password 123' })
    service.setOffline(true)
    await assert.rejects(one.status(), error => !error.message.includes('upstream-private-detail'))
    await one.logout()
    assert.equal((await one.status()).user, null, 'offline logout removes persisted session')
    assert.ok(service.calls.every(call => call.headers.get('apikey') === config.key))
    assert.equal(service.calls.some(call => /api\/ai/.test(call.url)), false)
  } finally { one.close(); two.close() }
})

test('re-registering an existing email never changes its password; recovery restores cross-device login', async () => {
  const service = accountService({ codeLength: 8 })
  const one = createCloudAccount(config, memory(), service.fetch), two = createCloudAccount(config, memory(), service.fetch)
  const replacement = 'new confirmed password 123'
  try {
    await one.register({ email, password })
    const first = await one.verify({ email, token: '11111111' })
    await one.logout()
    assert.deepEqual(await two.register({ email, password: replacement }), { user: null, verificationRequired: true })
    assert.equal((await two.status()).user, null)
    await assert.rejects(two.login({ email, password: replacement }), /重复注册不会修改原密码/)
    assert.equal((await one.login({ email, password })).id, first.id)
    await one.logout()
    await two.recover({ email }); await two.verifyRecovery({ email, token: '22222222' })
    await two.resetPassword({ password: replacement })
    assert.equal((await two.status()).user, null, 'recovery does not sign in before password reset')
    assert.equal((await one.login({ email, password: replacement })).id, first.id)
    assert.equal((await two.login({ email, password: replacement })).id, first.id)
  } finally { one.close(); two.close() }
})

test('mail failures preserve a safe error code and status without exposing SMTP details', async () => {
  const service = accountService()
  const fetcher = async (input, init) => /\/auth\/v1\/(signup|recover|resend)/.test(String(input))
    ? new Response(JSON.stringify({ code: 'unexpected_failure', msg: 'private SMTP credentials and diagnostic' }), { status: 500, headers: { 'x-supabase-api-version': '2024-01-01' } })
    : service.fetch(input, init)
  const account = createCloudAccount(config, memory(), fetcher)
  try {
    for (const operation of [() => account.register({ email, password }), () => account.resend({ email }), () => account.recover({ email })]) {
      await assert.rejects(operation(), error => {
        assert.equal(error.code, 'unexpected_failure'); assert.equal(error.status, 500)
        assert.match(error.message, /HTTP 500/); assert.match(error.message, /SMTP/)
        assert.doesNotMatch(error.message, /private SMTP credentials/)
        return true
      })
    }
  } finally { account.close() }
})

test('device network failures are identified without blaming SMTP or leaking transport details', async () => {
  const account = createCloudAccount(config, memory(), async () => { throw new TypeError('private proxy detail') })
  try {
    for (const operation of [() => account.register({ email, password }), () => account.resend({ email }), () => account.recover({ email })]) {
      await assert.rejects(operation(), error => {
        assert.equal(error.code, 'network_error'); assert.equal(error.status, 503)
        assert.match(error.message, /无法连接账号服务/)
        assert.doesNotMatch(error.message, /SMTP|private proxy detail/)
        return true
      })
    }
  } finally { account.close() }
})

test('email confirmation cannot be silently disabled in the hosted service', async () => {
  const service = accountService(); service.setInstantConfirm(true)
  const account = createCloudAccount(config, memory(), service.fetch)
  try {
    await assert.rejects(account.register({ email, password }), /必须开启邮箱确认/)
    assert.equal((await account.status()).user, null)
  } finally { account.close() }
})

test('eight-digit signup and recovery codes are sent intact; invalid lengths are rejected before sending', async () => {
  const service = accountService({ codeLength: 8 })
  const account = createCloudAccount(config, memory(), service.fetch)
  try {
    await account.register({ email, password })
    for (const token of ['12345', '123456789', '12345abc']) {
      const before = service.calls.length
      await assert.rejects(account.verify({ email, token }), /6–8 位/)
      await assert.rejects(account.verifyRecovery({ email, token }), /6–8 位/)
      assert.equal(service.calls.length, before)
    }
    const user = await account.verify({ email, token: '11111111' })
    assert.equal(user.email, email)
    await account.logout()
    await account.recover({ email })
    await account.verifyRecovery({ email, token: '22222222' })
    await account.resetPassword({ password: 'new test password 123' })
    assert.deepEqual(service.calls.filter(call => new URL(call.url).pathname.endsWith('/verify')).map(call => call.body.token), ['11111111', '22222222'])
  } finally { account.close() }
})

test('desktop remember stores encrypted sessions separately; temporary sessions and unavailable encryption never write tokens', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'home3d-cloud-storage-'))
  await writeFile(join(dataDir, 'accounts.json'), 'legacy-account-unchanged')
  const service = accountService()
  const first = createCloudAccount(config, await desktopAccountStorage(dataDir, encryptor), service.fetch)
  await first.register({ email, password })
  await first.verify({ email, token: '111111', remember: true })
  first.close()
  const disk = await readFile(join(dataDir, 'cloud-auth.bin'), 'utf8')
  assert.doesNotMatch(disk, /private-refresh|access_token|test password/)
  assert.equal(await readFile(join(dataDir, 'accounts.json'), 'utf8'), 'legacy-account-unchanged')
  const second = createCloudAccount(config, await desktopAccountStorage(dataDir, encryptor), service.fetch)
  try {
    assert.equal((await second.status()).user.email, email)
    await second.login({ email, password, remember: false })
    await assert.rejects(readFile(join(dataDir, 'cloud-auth.bin')), { code: 'ENOENT' })
  } finally { second.close() }
  const noCrypto = createCloudAccount(config, await desktopAccountStorage(dataDir, null), service.fetch)
  try {
    await noCrypto.login({ email, password, remember: true })
    await assert.rejects(readFile(join(dataDir, 'cloud-auth.bin')), { code: 'ENOENT' })
  } finally { noCrypto.close() }
})

test('desktop cloud routes require window cookie and same origin, expose profiles only, preserve AI availability', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'home3d-cloud-server-'))
  const service = accountService(), nativeFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => String(url).startsWith(config.url) ? service.fetch(url, options) : nativeFetch(url, options)
  let local
  try {
    local = await startDesktopServer({ root: dataDir, dataDir, cloudConfig: config, encryptor,
      cloudSdkFile: new URL('../.local/cloud-auth/cloud-auth-sdk.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'),
      apiFactory: () => ({ configureServer(server) { server.middlewares.use((_req,res) => res.end('{"ok":true}')) } }) })
    const request = async (path, body, headers = {}) => {
      const response = await nativeFetch(local.origin + path, { method: body ? 'POST' : 'GET', headers: { Cookie: local.cookie, 'Content-Type': 'application/json', Origin: local.origin, ...headers }, body: body ? JSON.stringify(body) : undefined })
      return { status: response.status, data: await response.json().catch(() => null) }
    }
    assert.equal((await request('/api/auth/status', null, { Cookie: '' })).status, 401)
    assert.equal((await request('/api/auth/register', { email, password }, { Origin: 'https://evil.test' })).status, 403)
    const registered = await request('/api/auth/register', { email, password })
    assert.equal(registered.data.verificationRequired, true)
    assert.equal((await request('/api/auth/login', { email, password })).data.code, 'email_not_confirmed')
    const verified = await request('/api/auth/verify', { email, token: '111111', remember: true })
    assert.equal(verified.data.user.email, email)
    const status = await request('/api/auth/status')
    assert.doesNotMatch(JSON.stringify(status), /access_token|refresh_token|signature|test password/)
    await request('/api/auth/logout', {})
    assert.equal((await request('/api/auth/password', { password })).status, 401)
    await request('/api/auth/recovery', { email })
    assert.equal((await request('/api/auth/recovery/verify', { email, token: '222222' })).status, 200)
    assert.equal((await request('/api/auth/status')).data.user, null)
    assert.equal((await request('/api/auth/password', { password: 'updated password 234' })).status, 200)
    service.setOffline(true)
    assert.equal((await request('/api/ai/status')).data.ok, true, 'AI stays independent from account service')
  } finally { await local?.close(); globalThis.fetch = nativeFetch }
})

test('cloud session initialization cannot block editor startup on an offline network', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'home3d-cloud-offline-'))
  let resolveInit
  const pendingInit = new Promise(resolve => { resolveInit = resolve })
  const local = await Promise.race([
    startDesktopServer({ root: dataDir, dataDir, cloudConfig: config,
      authFactory: () => ({ init: () => pendingInit, status: () => ({ user: null }), close: resolveInit }) }),
    new Promise((_,reject) => { const timer = setTimeout(() => reject(new Error('account service blocked startup')), 1000); timer.unref() }),
  ])
  try { assert.equal((await fetch(local.origin + '/')).status, 404) }
  finally { resolveInit(); await local.close() }
})
