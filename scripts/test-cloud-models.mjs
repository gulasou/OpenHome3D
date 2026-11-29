import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCloudAccount } from '../.local/cloud-auth/cloud-auth-sdk.mjs'
import { cloudModelService } from './fixtures/cloud-model-service.mjs'
import { startDesktopServer } from '../desktop/server.mjs'

const config = { url: 'https://offline-accounts.supabase.co', key: 'sb_publishable_offline-models' }
const memory = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key), remember() {} } }
const thumbnail = 'data:image/png;base64,iVBORw0KGgo='
function modelPackage(external = false) {
  const document = { asset: { version: '2.0' }, scenes: [{ nodes: [] }], buffers: external ? [{ uri: 'https://private.invalid/file.bin' }] : [] }
  const json = Buffer.from(JSON.stringify(document)), padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32)
  json.copy(padded)
  const glb = Buffer.alloc(20 + padded.length)
  glb.writeUInt32LE(0x46546c67); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8)
  glb.writeUInt32LE(padded.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); padded.copy(glb, 20)
  return JSON.stringify({ format: 'home3d-model', version: 1, def: { id: 'upload:old', name: '云端椅子', brand: 'MY UPLOADS', kind: 'upload', type: 'SEATING', footprint: [1, 1], height: 1, wallMountConfig: { turn: 1, size: [1, 1, 1] } }, data: glb.toString('base64') })
}
async function account(service, email) {
  const a = createCloudAccount(config, memory(), service.fetch)
  await a.register({ email, password: 'offline model password' })
  const user = await a.verify({ email, token: '11111111' })
  return { a, user }
}

test('shared models: all signed-in accounts read; only publisher deletes; private uploads, retries, invalid assets and RLS', async () => {
  const service = await cloudModelService(), { a, user } = await account(service, 'models-a@example.com'), { a: b, user: other } = await account(service, 'models-b@example.com')
  try {
    const id = randomUUID(), json = modelPackage(), publish = { userId: user.id, id, json, thumbnail }
    const saved = await a.models.publish(publish)
    assert.equal((await a.models.publish(publish)).id, id, 'identical retries publish one immutable model')
    assert.equal(saved.review_status,'pending')
    assert.deepEqual(await b.models.list({userId:other.id}),[])
    await assert.rejects(b.models.download({userId:other.id,id}))
    await service.sql("insert into home3d_ops.roles values($1,'review')",[user.id])
    await a.ops.review(id,0,'published','')
    assert.equal((await b.models.list({ userId: other.id }))[0].id, saved.id)
    assert.equal((await b.models.list({ userId: other.id, search: '椅子' })).length, 1)
    assert.equal((await b.models.list({ userId: other.id, search: '不存在' })).length, 0)
    assert.equal((await b.models.download({ userId: other.id, id })).json, json)
    await assert.rejects(b.models.remove({ userId: other.id, id }), /只能删除/)
    const token = [...service.sessions.values()].find(s => s.user.id === other.id).access_token
    const ownerToken = [...service.sessions.values()].find(s => s.user.id === user.id).access_token
    const fileUrl = config.url + '/storage/v1/object/home3d-models/' + saved.object_path
    assert.equal((await service.fetch(fileUrl)).status, 404, 'anonymous readers cannot download shared files')
    const protectedFile = await service.fetch(config.url + '/storage/v1/object/home3d-models', {
      method: 'DELETE', headers: { Authorization: 'Bearer ' + ownerToken }, body: JSON.stringify({ prefixes: [saved.object_path] }),
    })
    assert.deepEqual(await protectedFile.json(), [], 'published files cannot be deleted directly')
    assert.equal((await service.fetch(fileUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: new Uint8Array([1]) })).status, 403, 'another user cannot replace the published upload')
    const forbidden = await service.fetch(config.url + '/rest/v1/rpc/delete_home3d_model', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify({ p_id: id }) })
    assert.equal(forbidden.status, 403)
    assert.equal((await service.fetch(config.url + '/rest/v1/home3d_models')).status, 403)
    const privatePath = `${user.id}/${randomUUID()}.json`
    service.files.set(privatePath, new Blob(['private']))
    await service.sql("insert into storage.objects(bucket_id,name,metadata) values('home3d-models',$1,'{\"size\":7}')", [privatePath])
    assert.equal((await service.fetch(config.url + '/storage/v1/object/home3d-models/' + privatePath, { headers: { Authorization: 'Bearer ' + token } })).status, 404)
    await assert.rejects(a.models.publish({ ...publish, id: randomUUID(), json: modelPackage(true) }), /内嵌/)
    await assert.rejects(a.models.publish({ ...publish, id: randomUUID(), json: json.replace('"version":1', '"version":2') }), /无效/)
    await assert.rejects(a.models.publish({ ...publish, thumbnail: 'https://invalid/evil.svg' }), /无效/)
    const downloaded = (await b.models.download({ userId: other.id, id })).json
    await a.models.remove({ userId: user.id, id })
    assert.equal((await b.models.list({ userId: other.id })).length, 0)
    assert.ok(downloaded.includes('云端椅子'))
    await assert.rejects(b.models.download({ userId: other.id, id }), /删除/)
    assert.equal((await service.fetch(config.url + '/storage/v1/object/unrelated-public-bucket/a.json', { method: 'POST', body: new Uint8Array([1]) })).status, 200)
  } finally { a.close(); b.close(); await service.close() }
})

test('shared model categories filter before pagination and combine with name search', async () => {
  const service = await cloudModelService(), { a, user } = await account(service, 'models-filter@example.com')
  try {
    const asset = JSON.parse(modelPackage())
    async function publish(name, category) {
      const json = JSON.stringify({ ...asset, def: { ...asset.def, name, type: category } })
      return a.models.publish({ userId: user.id, id: randomUUID(), json, thumbnail })
    }
    const cabinet = await publish('胡桃木柜', 'STORAGE')
    for (let i = 0; i < 12; i++) await publish(`胡桃木椅 ${i + 1}`, 'SEATING')
    const list = filters => a.models.list({ userId: user.id, ...filters })
    assert.deepEqual((await list({ page: 1, category: '' })).map(m => m.id), [cabinet.id])
    assert.deepEqual((await list({ category: 'STORAGE', search: '胡桃木' })).map(m => m.id), [cabinet.id])
    assert.deepEqual(await list({ category: 'STORAGE', search: '椅' }), [])
    await assert.rejects(list({ category: 'unknown' }))
  } finally { a.close(); await service.close() }
})

test('desktop cloud-model proxy requires window cookie and same origin, returns model data without session tokens', async () => {
  const service = await cloudModelService(), nativeFetch = globalThis.fetch
  globalThis.fetch = (url, init) => String(url).startsWith(config.url) ? service.fetch(url, init) : nativeFetch(url, init)
  let server
  try {
    const { a, user } = await account(service, 'models-proxy@example.com')
    const id = randomUUID(); await a.models.publish({ userId: user.id, id, json: modelPackage(), thumbnail }); a.close()
    const dataDir = await mkdtemp(join(tmpdir(), 'home3d-models-'))
    server = await startDesktopServer({ root: dataDir, dataDir, cloudConfig: config, cloudSdkFile: fileURLToPath(new URL('../.local/cloud-auth/cloud-auth-sdk.mjs', import.meta.url)) })
    const request = (path, body, headers = {}) => nativeFetch(server.origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: server.cookie, Origin: server.origin, ...headers }, body: JSON.stringify(body) })
    await request('/api/auth/login', { email: user.email, password: 'offline model password', remember: false })
    assert.equal((await request('/api/models/list', { userId: user.id }, { Cookie: '' })).status, 401)
    assert.equal((await request('/api/models/list', { userId: user.id }, { Origin: 'https://evil.invalid' })).status, 403)
    const result = await request('/api/models/download', { userId: user.id, id }), text = await result.text()
    assert.equal(result.status, 200); assert.ok(text.includes('云端椅子')); assert.doesNotMatch(text, /access_token|refresh_token/)
    const ticket=randomUUID(),message=randomUUID(),png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jOdoAAAAASUVORK5CYII='
    const payload={ticket,id:message,title:'模型预览',body:'请检查截图',images:[png],user:user.id}
    assert.equal((await request('/api/operations/message',payload,{Cookie:''})).status,401)
    assert.equal((await request('/api/operations/message',payload,{Origin:'https://elsewhere.invalid'})).status,403)
    assert.equal((await request('/api/operations/message',payload)).status,200)
    assert.equal((await request('/api/operations/message',payload)).status,200,'lost response retry creates one message')
    const thread=await (await request('/api/operations/messages',{id:ticket})).json()
    assert.equal(thread.result.length,1)
    const picture=await (await request('/api/operations/picture',{path:thread.result[0].files[0]})).json()
    assert.equal(picture.result,png)
    assert.equal((await request('/api/operations/grant',{role:'admin'})).status,405)
  } finally { await server?.close(); globalThis.fetch = nativeFetch; await service.close() }
})
