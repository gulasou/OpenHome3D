import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createLocalAuth, AuthError } from '../desktop/auth.mjs'

const fakeEncryptor = {
  encrypt: value => Buffer.from(`enc:${value}`, 'utf8').toString('base64'),
  decrypt: value => Buffer.from(value, 'base64').toString('utf8').replace(/^enc:/, ''),
}
const make = async (options = {}) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'home3d-auth-'))
  const auth = createLocalAuth({ dataDir, encryptor: fakeEncryptor, ...options })
  await auth.init()
  return { auth, dataDir }
}
const password = 'correct horse battery'

test('local account: register, sign in, profile and normalized email', async () => {
  const { auth, dataDir } = await make()
  const user = await auth.register({ email: '  OWNER@Example.COM ', password, nickname: '小屋主' })
  assert.equal(user.email, 'owner@example.com')
  assert.equal(user.nickname, '小屋主')
  assert.deepEqual(auth.status().user, user)
  const stored = readFileSync(join(dataDir, 'accounts.json'), 'utf8')
  assert.doesNotMatch(stored, /correct horse battery/)
  assert.match(stored, /"passwordHash": "scrypt\$16384\$8\$1\$/)
  assert.doesNotMatch(stored, /"token":/)
  await auth.logout()
  assert.equal(auth.status().user, null)
  assert.deepEqual((await auth.login({ email: 'owner@example.com', password, remember: false })).id, user.id)
  assert.equal(auth.status().user?.nickname, '小屋主')
})

test('local account: validation, duplicates and wrong password lockout', async () => {
  const { auth } = await make()
  await assert.rejects(auth.register({ email: 'bad', password }), { code: 'invalid-email' })
  await assert.rejects(auth.register({ email: 'a@b.co', password: 'short' }), { code: 'invalid-password' })
  await auth.register({ email: 'a@b.co', password })
  await assert.rejects(auth.register({ email: 'A@B.CO', password }), { code: 'duplicate-email' })
  for (let i = 0; i < 5; i++) await assert.rejects(auth.login({ email: 'a@b.co', password: 'wrong pass' }), { code: 'invalid-credentials' })
  await assert.rejects(auth.login({ email: 'a@b.co', password }), { code: 'locked' })
})

test('local account: remembered session survives restart and logout clears it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'home3d-auth-'))
  const first = createLocalAuth({ dataDir, encryptor: fakeEncryptor })
  await first.init()
  const user = await first.register({ email: 'remember@example.com', password, remember: true })
  assert.ok(readFileSync(join(dataDir, 'auth.bin')).length > 0)
  const second = createLocalAuth({ dataDir, encryptor: fakeEncryptor })
  await second.init()
  assert.deepEqual(second.status().user, user)
  await second.logout()
  assert.equal(second.status().user, null)
  const third = createLocalAuth({ dataDir, encryptor: fakeEncryptor })
  await third.init()
  assert.equal(third.status().user, null)
})

test('local account: no encryptor means no persistent session', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'home3d-auth-'))
  const first = createLocalAuth({ dataDir })
  await first.init()
  await first.register({ email: 'memory@example.com', password, remember: true })
  const second = createLocalAuth({ dataDir })
  await second.init()
  assert.equal(second.status().user, null)
})

test('local account: session expiry, nickname update and account deletion', async () => {
  let clock = Date.now()
  const { auth, dataDir } = await make({ now: () => clock })
  const user = await auth.register({ email: 'delete@example.com', password, nickname: '旧昵称' })
  const updated = await auth.updateNickname({ nickname: '  新昵称  ' })
  assert.equal(updated.nickname, '新昵称')
  clock += 31 * 24 * 60 * 60 * 1000
  assert.equal(auth.status().user, null)
  await assert.rejects(auth.updateNickname({ nickname: 'x' }), { code: 'unauthorized' })
  await auth.login({ email: 'delete@example.com', password, remember: false })
  await assert.rejects(auth.deleteAccount({ password: 'wrong pass' }), { code: 'invalid-credentials' })
  await auth.deleteAccount({ password })
  assert.equal(auth.status().user, null)
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'accounts.json'), 'utf8')).users.length, 0)
  await assert.rejects(auth.login({ email: 'delete@example.com', password }), { code: 'invalid-credentials' })
  assert.equal(user.email, 'delete@example.com')
})

test('local account: corrupt store fails closed without overwriting it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'home3d-auth-'))
  const store = join(dataDir, 'accounts.json')
  writeFileSync(store, '{not json')
  const auth = createLocalAuth({ dataDir, encryptor: fakeEncryptor })
  await assert.rejects(auth.init(), AuthError)
  assert.equal(readFileSync(store, 'utf8'), '{not json')
  assert.throws(() => auth.status(), { code: 'unavailable' })
})
