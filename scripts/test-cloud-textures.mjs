import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCloudAccount } from '../.local/cloud-auth/cloud-auth-sdk.mjs'
import { startDesktopServer } from '../desktop/server.mjs'
import { cloudModelService } from './fixtures/cloud-model-service.mjs'

const config = {url:'https://offline-accounts.supabase.co',key:'sb_publishable_offline-textures'}
const data = 'data:image/jpeg;base64,' + (await readFile(new URL('../brand/toy-banner.jpg',import.meta.url))).toString('base64')
async function account(service,email) {
  const values = new Map()
  const sdk = createCloudAccount(config,{getItem:k => values.get(k) ?? null,setItem:(k,v) => values.set(k,v),removeItem:k => values.delete(k),remember(){}},service.fetch)
  await sdk.register({email,password:'offline test password'})
  const {id} = await sdk.verify({email,token:'11111111'})
  return {sdk,id}
}
test('shared texture publishing, review, applying a downloaded JPEG and desktop routing', async () => {
  const service = await cloudModelService()
  const owner = await account(service,'texture-owner@example.com')
  const reader = await account(service,'texture-reader@example.com')
  const moderator = await account(service,'texture-moderator@example.com')
  let server
  try {
    const id = randomUUID(), upload = {userId:owner.id,id,name:'地砖',surface:'floor',widthM:0.8,data,thumbnail:data}
    const a = owner.sdk.textures, b = reader.sdk.textures, ops = moderator.sdk.textures
    await assert.rejects(a.publish({...upload, data:'https://private.example/room.jpg'}))
    await assert.rejects(a.publish({...upload, thumbnail:'data:image/png;base64,AQID'}))
    await assert.rejects(a.publish({...upload, widthM:0}))
    assert.equal(service.files.size,0)
    const saved = await a.publish(upload)
    assert.equal(saved.review_status,'pending')
    assert.equal((await a.publish(upload)).id,id)
    assert.equal((await a.list({userId:owner.id,scope:'mine',surface:'floor'}))[0].width_m,0.8)
    assert.deepEqual(await a.list({userId:owner.id,scope:'mine',surface:'wall'}),[])
    assert.deepEqual(await a.list({userId:owner.id}),[])
    await assert.rejects(b.download({userId:reader.id,id}))
    await assert.rejects(b.review({userId:reader.id,id,revision:0,state:'published'}))
    assert.deepEqual(await moderator.sdk.ops.roles(),[])
    await service.sql("insert into home3d_ops.roles values($1,'review')",[moderator.id])
    assert.equal((await ops.list({userId:moderator.id,scope:'review',state:'pending'}))[0].id,id)
    assert.equal((await ops.download({userId:moderator.id,id})).data,data)
    await ops.review({userId:moderator.id,id,revision:0,state:'rejected',reason:'重新核对比例'})
    await a.review({userId:owner.id,id,revision:1,state:'pending'})
    await assert.rejects(ops.review({userId:moderator.id,id,revision:0,state:'published'}),/刷新/)
    await ops.review({userId:moderator.id,id,revision:2,state:'published'})
    assert.equal((await b.list({userId:reader.id,surface:'floor'}))[0].name,'地砖')
    const downloaded = await b.download({userId:reader.id,id})
    assert.equal(downloaded.data,data)
    assert.equal(downloaded.texture.width_m,0.8)
    await assert.rejects(b.remove({userId:reader.id,id}))
    const original = service.files.get(saved.object_path)
    service.files.set(saved.object_path,new Blob(['broken']))
    await assert.rejects(b.download({userId:reader.id,id}),/不完整/)
    service.files.set(saved.object_path,original)

    const dir = await mkdtemp(join(tmpdir(),'home3d-textures-'))
    server = await startDesktopServer({root:dir,dataDir:dir,cloudConfig:config,authFactory:() => reader.sdk})
    const post = (operation,body,headers={}) => fetch(server.origin+'/api/textures/'+operation,{method:'POST',
      headers:{'Content-Type':'application/json',Cookie:server.cookie,Origin:server.origin,...headers},body:JSON.stringify(body)})
    const key = {userId:reader.id,id}
    assert.equal((await post('download',key,{Cookie:''})).status,401)
    assert.equal((await post('download',key,{Origin:'https://elsewhere.invalid'})).status,403)
    assert.equal((await post('download',{...key,userId:owner.id})).status,401)
    assert.equal((await post('toString',key)).status,405)
    const reply = await (await post('download',key)).json()
    assert.equal(reply.result.data,data)
    assert.doesNotMatch(JSON.stringify(reply),/access_token|refresh_token/)
    const submitted = await (await post('publish',{...upload,id:randomUUID(),userId:reader.id})).json()
    assert.equal(submitted.result.review_status,'pending')
    await ops.review({userId:moderator.id,id,revision:3,state:'offline',reason:'停用'})
    assert.deepEqual(await b.list({userId:reader.id}),[])
    assert.deepEqual(await a.remove({userId:owner.id,id}),{cleanupPending:false})
    assert.equal(service.files.has(saved.object_path),false)
    assert.deepEqual(await a.remove({userId:owner.id,id}),{cleanupPending:false})
  } finally {
    await server?.close(); owner.sdk.close(); reader.sdk.close(); moderator.sdk.close(); await service.close()
  }
})
