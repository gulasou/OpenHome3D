import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCloudAccount } from '../.local/cloud-auth/cloud-auth-sdk.mjs'
import { startDesktopServer } from '../desktop/server.mjs'
import { cloudProjectService } from './fixtures/cloud-project-service.mjs'

const config = { url: 'https://offline-accounts.supabase.co', key: 'sb_publishable_offline-test-public-key' }
const password = 'offline project password 123'
const json = JSON.stringify({ format: 'home3d-cartoon', version: 1, scene: { marker: '完整工程' }, models: [], photos: [] })
const memory = () => { const data = new Map(); return { getItem: key => data.get(key) ?? null, setItem: (key,value) => data.set(key,value), removeItem: key => data.delete(key), remember() {} } }
async function account(service, email) {
  const value = createCloudAccount(config, memory(), service.fetch)
  if (!service.users.has(email)) { await value.register({ email, password }); await value.verify({ email, token: '11111111' }) }
  else await value.login({ email, password })
  return value
}
test('SDK: upload/download, same-account devices, isolation, rename/delete and concurrent edits', async () => {
  const service = cloudProjectService()
  const one = await account(service, 'one@example.com'), two = await account(service, 'one@example.com'), stranger = await account(service, 'other@example.com')
  const owner = (await one.status()).user.id, other = (await stranger.status()).user.id
  try {
    const result = await one.projects.save({ userId: owner, title: '装修工程', json })
    const p = result.project
    assert.equal(result.cleanupPending, false)
    assert.equal(service.files.size, 1)
    assert.equal((await two.projects.list({ userId: owner }))[0].id, p.id)
    assert.equal((await two.projects.download({ userId: owner, id: p.id })).json, json)
    assert.deepEqual(await stranger.projects.list({ userId: other }), [])
    await assert.rejects(stranger.projects.download({ userId: other, id: p.id }), /不存在|无权/)
    await assert.rejects(stranger.projects.list({ userId: owner }), /账号已变化/)
    const renamed = await two.projects.rename({ userId: owner, id: p.id, title: '新名称', revision: p.revision })
    assert.equal(renamed.revision, 2)
    await assert.rejects(one.projects.save({ userId: owner, id: p.id, revision: p.revision, title: p.title, json }), error => error.code === 'conflict')
    assert.equal(service.files.size, 1, 'stale revision is rejected before uploading')
    const updated = await one.projects.save({ userId: owner, id: p.id, revision: renamed.revision, title: '新内容', json })
    assert.equal(updated.project.revision, 3)
    assert.equal(service.files.size, 1, 'unused previous blob is removed only after publishing')
    await assert.rejects(two.projects.remove({ userId: owner, id: p.id, revision: 2 }), /其他设备修改/)
    await two.projects.remove({ userId: owner, id: p.id, revision: 3 })
    assert.equal(service.files.size, 0); assert.equal(service.projects.size, 0)
    const before = service.projectCalls.length
    await assert.rejects(one.projects.save({ userId: owner, title: 'invalid', json: '{}' }), /完整/)
    await assert.rejects(one.projects.save({ userId: owner, title: 'too large', json: 'x'.repeat(50*1024*1024+1) }), /超过 50/)
    assert.equal(service.projectCalls.length, before)
    await one.logout(); await assert.rejects(one.projects.list({ userId: owner }), /先登录/)
  } finally { one.close(); two.close(); stranger.close() }
})

test('SDK: failed uploads/publications preserve saved data; lost publish response cannot delete current blob', async () => {
  const service = cloudProjectService(), one = await account(service, 'one@example.com')
  const userId = (await one.status()).user.id
  try {
    const saved = (await one.projects.save({ userId, title: '原工程', json })).project
    service.failUpload(true)
    await assert.rejects(one.projects.save({ userId, id: saved.id, revision: 1, title: '失败', json }))
    assert.equal(service.projects.get(saved.id).revision, 1)
    service.failUpload(false); service.failPublish(true)
    await assert.rejects(one.projects.save({ userId, id: saved.id, revision: 1, title: '失败', json }))
    assert.ok(service.files.has(saved.object_path)); assert.equal(service.projects.get(saved.id).title, '原工程')
    service.failPublish(false); service.losePublishResponse(true)
    await assert.rejects(one.projects.save({ userId, id: saved.id, revision: 1, title: '服务端已保存', json }))
    assert.ok(service.files.has(service.projects.get(saved.id).object_path), 'uncertain response must never delete the published upload')
    service.losePublishResponse(false)
    const current = service.projects.get(saved.id)
    service.failCleanup(true)
    const updated = await one.projects.save({ userId, id: saved.id, revision: current.revision, title: '清理失败仍保存', json })
    assert.equal(updated.cleanupPending, true)
    assert.ok(service.files.has(updated.project.object_path))
  } finally { one.close() }
})

test('desktop: project routes reuse protected cloud session without exposing tokens or reaching AI', async () => {
  const service = cloudProjectService(), nativeFetch = globalThis.fetch
  globalThis.fetch = (input, init) => String(input).startsWith(config.url) ? service.fetch(input,init) : nativeFetch(input,init)
  const dataDir = await mkdtemp(join(tmpdir(), 'home3d-projects-'))
  let local
  try {
    local = await startDesktopServer({ root: dataDir, dataDir, cloudConfig: config,
      cloudSdkFile: fileURLToPath(new URL('../.local/cloud-auth/cloud-auth-sdk.mjs', import.meta.url)) })
    const call = async (path, body, headers = {}) => {
      const r = await nativeFetch(local.origin+path, { method:'POST', headers: { Cookie: local.cookie, Origin: local.origin, 'Content-Type':'application/json', ...headers }, body:JSON.stringify(body) })
      return { status:r.status, data:await r.json().catch(()=>null) }
    }
    const input = { userId: '00000000-0000-4000-8000-000000000001' }
    assert.equal((await call('/api/projects/list', input, { Cookie:'' })).status,401)
    assert.equal((await call('/api/projects/list', input, { Origin:'https://evil.test' })).status,403)
    assert.equal((await call('/api/projects/list', input)).status,401)
    await call('/api/auth/register', {email:'desktop@example.com',password})
    const verified = await call('/api/auth/verify',{email:'desktop@example.com',token:'11111111'})
    const userId = verified.data.user.id
    const saved = await call('/api/projects/save',{userId,title:'桌面工程',json})
    assert.equal(saved.status,200)
    const id = saved.data.result.project.id
    const downloaded = await call('/api/projects/download',{userId,id})
    assert.equal(downloaded.data.result.json,json)
    assert.doesNotMatch(JSON.stringify(downloaded),/access_token|refresh_token|private-refresh/)
    assert.equal((await call('/api/projects/delete',{userId,id,revision:1})).status,200)
  } finally { await local?.close(); globalThis.fetch=nativeFetch }
})
