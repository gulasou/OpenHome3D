import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { setTimeout as sleep } from 'node:timers/promises'
import { createCloudAccount } from '../.local/cloud-auth/cloud-auth-sdk.mjs'
import { remoteAiService } from './fixtures/remote-ai-service.mjs'
import { runRemoteWorker, validateInput, localAiExecutor } from './remote-ai-worker.mjs'

const config={url:'https://offline-accounts.supabase.co',key:'sb_publishable_offline-public'}
const image='data:image/png;base64,iVBORw0KGgo='
const input={provider:'codex',image,images:[],prompt:'Preserve room',aspect:'3:2'}
const storage=()=>{const values=new Map();return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key),remember(){}}}
async function account(service,email){const a=createCloudAccount(config,storage(),service.fetch);await a.register({email,password:'offline password 123'});const user=await a.verify({email,token:'11111111'});return {a,user}}
const admin=service=>createClient(config.url,'sb_secret_worker-fixture',{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:service.fetch}})
async function until(fn){const end=Date.now()+7000;while(Date.now()<end){const value=await fn();if(value)return value;await sleep(20)}throw new Error('Remote AI check timed out')}
async function enqueue(a,user,kind='render',body=input){const id=randomUUID();await a.remoteAi.reserve({userId:user.id,id,kind});await a.remoteAi.upload({userId:user.id,id,json:JSON.stringify(body)});await a.remoteAi.submit({userId:user.id,id});return id}

test('verified account keeps its session after a temporary account check failure',async()=>{
 const service=await remoteAiService()
 let unavailable=false
 const a=createCloudAccount(config,storage(),(url,init)=>unavailable && String(url).endsWith('/auth/v1/user')
   ? Promise.resolve(new Response('{}',{status:429,headers:{'Content-Type':'application/json'}}))
   : service.fetch(url,init))
 try{
  const email='verified@example.com'
  await a.register({email,password:'offline password 123'})
  const user=await a.verify({email,token:'11111111'})
  unavailable=true
  await assert.rejects(a.remoteAi.status({userId:user.id}),{code:'auth-unavailable',status:429})
  unavailable=false
  assert.equal((await a.status()).user.id,user.id)
  assert.equal((await a.remoteAi.status({userId:user.id})).online,false)
 }finally{a.close();await service.close()}
})

test('PostgreSQL and SDK: authenticated private queue, immutable files, owner isolation, quotas, leases and offline checks',async()=>{
 const s=await remoteAiService(),{a,user}=await account(s,'one@example.com'),{a:b,user:other}=await account(s,'other@example.com'),worker=admin(s),instance=randomUUID()
 try{
  await assert.rejects(a.remoteAi.reserve({userId:user.id,id:randomUUID(),kind:'render'}),/离线/)
  assert.equal((await worker.rpc('home3d_ai_heartbeat',{p_worker:instance,p_available:true})).data,true)
  const id=await enqueue(a,user),job=await a.remoteAi.get({userId:user.id,id})
  assert.equal(job.status,'queued')
  await assert.rejects(b.remoteAi.get({userId:other.id,id}),/无权/)
  await assert.rejects(b.remoteAi.cancel({userId:user.id,id}),/登录/)
  assert.equal(await b.remoteAi.cancel({userId:other.id,id}),false)
  await assert.rejects(a.remoteAi.reserve({userId:user.id,id:randomUUID(),kind:'render'}),/尚未结束/)
  const token=[...s.sessions.values()].find(v=>v.user.id===other.id).access_token
  const stranger=createClient(config.url,config.key,{auth:{persistSession:false},global:{fetch:s.fetch,headers:{Authorization:`Bearer ${token}`}}})
  assert.ok((await stranger.storage.from('home3d-ai').download(job.input_path)).error,'another account cannot download the input')
  assert.ok((await stranger.rpc('home3d_ai_claim',{p_worker:instance})).error)
  const anonymous=createClient(config.url,config.key,{auth:{persistSession:false},global:{fetch:s.fetch}})
  assert.ok((await anonymous.rpc('home3d_ai_status')).error)
  assert.ok((await anonymous.storage.from('home3d-ai').upload('someone/input.json',new Uint8Array([1]),{contentType:'application/json'})).error)
  assert.equal((await anonymous.storage.from('unrelated-public-bucket').upload('allowed.json',new Uint8Array([1]),{contentType:'application/json'})).error,null,'existing permissive rules on unrelated buckets still work')
  const ownToken=[...s.sessions.values()].find(v=>v.user.id===user.id).access_token
  const own=createClient(config.url,config.key,{auth:{persistSession:false},global:{fetch:s.fetch,headers:{Authorization:`Bearer ${ownToken}`}}})
  assert.ok((await own.storage.from('home3d-ai').upload(`${user.id}/${id}/result.json`,new Uint8Array([1]),{contentType:'application/json'})).error)
  assert.equal((await own.storage.from('home3d-ai').remove([job.input_path])).data.length,0)
  assert.ok((await own.storage.from('home3d-ai').upload(job.input_path,new Uint8Array([1]),{contentType:'application/json',upsert:true})).error)
  const otherJob=await enqueue(b,other)
  assert.equal((await b.remoteAi.get({userId:other.id,id:otherJob})).status,'queued')
  const claim=(await worker.rpc('home3d_ai_claim',{p_worker:instance})).data
  assert.equal(claim.id,id);assert.equal((await worker.rpc('home3d_ai_claim',{p_worker:instance})).data,null)
  assert.equal((await worker.rpc('home3d_ai_heartbeat',{p_worker:randomUUID(),p_available:true})).data,false)
  assert.equal(await b.remoteAi.cancel({userId:other.id,id:otherJob}),true)
  await a.remoteAi.cancel({userId:user.id,id})
  assert.equal((await worker.rpc('home3d_ai_finish',{p_worker:instance,p_id:id,p_lease:randomUUID(),p_success:false})).data,false)
  assert.equal((await worker.rpc('home3d_ai_finish',{p_worker:instance,p_id:id,p_lease:claim.lease,p_success:false})).data,true)
  assert.equal((await a.remoteAi.get({userId:user.id,id})).status,'cancelled')
  for(let i=0;i<9;i++){const next=randomUUID();await a.remoteAi.reserve({userId:user.id,id:next,kind:'render'});await a.remoteAi.cancel({userId:user.id,id:next})}
  await assert.rejects(a.remoteAi.reserve({userId:user.id,id:randomUUID(),kind:'render'}),/上限/)
  const interrupted=await enqueue(b,other)
  const interruptedClaim=(await worker.rpc('home3d_ai_claim',{p_worker:instance})).data
  assert.equal(interruptedClaim.id,interrupted)
  await s.sql("update public.home3d_ai_worker set heartbeat=now()-interval '60 seconds'")
  assert.equal((await b.remoteAi.status({userId:other.id})).online,false)
  const replacement=randomUUID()
  assert.equal((await worker.rpc('home3d_ai_heartbeat',{p_worker:replacement,p_available:true})).data,true)
  assert.equal((await b.remoteAi.get({userId:other.id,id:interrupted})).status,'failed')
  assert.ok((await worker.rpc('home3d_ai_finish',{p_worker:instance,p_id:interrupted,p_lease:interruptedClaim.lease,p_success:true})).error)
  assert.equal((await worker.rpc('home3d_ai_claim',{p_worker:replacement})).data,null,'interrupted task is never automatically re-enqueued')
 }finally{a.close();b.close();await s.close()}
})

test('worker: single execution, result retrieval, queued/running cancellation, invalid payload and no automatic retry',async()=>{
 const s=await remoteAiService(),{a,user}=await account(s,'worker-ui@example.com'),worker=admin(s),ctrl=new AbortController()
 let executions=0,wait=false
 const running=runRemoteWorker(worker,{signal:ctrl.signal,intervalMs:20,log(){},available:async()=>({codex:true,wan:true}),execute:async(kind,body,signal)=>{
   executions++;if(wait){await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));throw new Error('cancelled')}
   return {ok:true,image:body.image,durationMs:1,model:'mock',aspect:body.aspect}
 }})
 try{
  await until(async()=>{try{return(await a.remoteAi.status({userId:user.id})).online}catch{return false}})
  await assert.rejects(runRemoteWorker(worker,{available:async()=>({codex:true,wan:true}),signal:AbortSignal.timeout(3000)}),/已有执行端持有连接/)
  const id=await enqueue(a,user,'render',{...input,aspect:'2:1'})
  await until(async()=>(await a.remoteAi.get({userId:user.id,id})).status==='succeeded')
  const panorama=JSON.parse(await a.remoteAi.result({userId:user.id,id}))
  assert.equal(panorama.image,image)
  assert.equal(panorama.aspect,'2:1')
  assert.throws(()=>validateInput('render',{...input,provider:'wan',aspect:'2:1'}))
  assert.equal(executions,1)
  wait=true;const stop=await enqueue(a,user)
  await until(async()=>(await a.remoteAi.get({userId:user.id,id:stop})).status==='running')
  await until(()=>executions===2);await a.remoteAi.cancel({userId:user.id,id:stop})
  await until(async()=>(await a.remoteAi.get({userId:user.id,id:stop})).status==='cancelled')
  assert.equal((await a.remoteAi.active({userId:user.id,kind:'render'})),null)
  wait=false;const wan=await enqueue(a,user,'render',{...input,provider:'wan'})
  await until(async()=>(await a.remoteAi.get({userId:user.id,id:wan})).status==='succeeded')
  assert.equal(executions,3)
  const invalid=await enqueue(a,user,'render',{...input,provider:'unknown'})
  await until(async()=>(await a.remoteAi.get({userId:user.id,id:invalid})).status==='failed')
  assert.equal(executions,3,'invalid payload never reaches either provider')
  assert.throws(()=>validateInput('understand',{provider:'codex',image,details:[{image,rect:[0,0,-1,4]}]}))
  assert.throws(()=>validateInput('understand',{provider:'wan',image}))
  assert.throws(()=>validateInput('render',{...input,provider:'wan',prompt:'x'.repeat(4801)}))
  await sleep(60);assert.equal(executions,3)
 }finally{ctrl.abort();await running;a.close();await s.close()}
})

test('Wan-only readiness supports rendering while rejecting unavailable Codex before execution',async()=>{
 const s=await remoteAiService(),{a,user}=await account(s,'wan-only@example.com'),worker=admin(s),ctrl=new AbortController()
 const called=[]
 const running=runRemoteWorker(worker,{signal:ctrl.signal,intervalMs:20,log(){},available:async()=>({codex:false,wan:true}),
  execute:async(_kind,body)=>{called.push(body.provider);return {ok:true,image:body.image,model:'wan2.7-image-pro'}}})
 try{
  await until(async()=>(await a.remoteAi.status({userId:user.id})).wanAvailable)
  assert.equal((await a.remoteAi.status({userId:user.id})).available,false)
  const wan=await enqueue(a,user,'render',{...input,provider:'wan'})
  await until(async()=>(await a.remoteAi.get({userId:user.id,id:wan})).status==='succeeded')
  const codex=await enqueue(a,user)
  await until(async()=>(await a.remoteAi.get({userId:user.id,id:codex})).status==='failed')
  assert.deepEqual(called,['wan'])
 }finally{ctrl.abort();await running;a.close();await s.close()}
})

test('worker waits for Codex and reconnects after a lost claim without replaying the job',async()=>{
 const s=await remoteAiService(),{a,user}=await account(s,'reconnect@example.com'),worker=admin(s),ctrl=new AbortController()
 const rpc=worker.rpc.bind(worker),logs=[]
 let ready=false,lost=false,executions=0,claims=0
 worker.rpc=async(name,args)=>{
  const result=await rpc(name,args)
  if(name==='home3d_ai_claim'){
   claims++
   if(result.data && !lost){lost=true;return {status:503,error:{message:'private upstream detail'}}}
  }
  return result
 }
 const running=runRemoteWorker(worker,{signal:ctrl.signal,intervalMs:50,log:line=>logs.push(line),available:async()=>({codex:ready,wan:false}),
  execute:async()=>{executions++;return {ok:true}}})
 try{
  await until(()=>logs.length)
  await sleep(100);assert.equal(claims,0)
  ready=true
  await sleep(10_100)
  const id=await enqueue(a,user)
  await until(()=>logs.some(line=>line.includes('领取任务失败（HTTP 503）')))
  assert.equal(executions,0)
  await sleep(46_000)
  await until(async()=>(await a.remoteAi.get({userId:user.id,id})).status==='failed')
  const next=await enqueue(a,user)
  await until(async()=>(await a.remoteAi.get({userId:user.id,id:next})).status==='succeeded')
  assert.equal(executions,1)
  assert.ok(logs.every(line=>!line.includes('private upstream detail')))
 }finally{ctrl.abort();await running;a.close();await s.close()}
})

test('executor: existing Codex API works with restricted tool flags, no worker secret in child, and abort',async()=>{
 const root=mkdtempSync(join(tmpdir(),'home3d-remote-executor-')),mock=join(root,'codex-mock.mjs')
 const names=['HOME3D_CODEX_BIN','CODEX_HOME','HOME3D_AI_MOCK','HOME3D_REMOTE_WORKER','SUPABASE_SERVICE_ROLE_KEY','DASHSCOPE_API_KEY'],old=Object.fromEntries(names.map(k=>[k,process.env[k]]))
 writeFileSync(mock,readFileSync(new URL('./fixtures/ai-mock-codex.mjs',import.meta.url)))
 writeFileSync(join(root,'config.json'),'{}');writeFileSync(join(root,'events.jsonl'),'')
 Object.assign(process.env,{HOME3D_CODEX_BIN:mock,CODEX_HOME:join(root,'codex'),HOME3D_AI_MOCK:root,HOME3D_REMOTE_WORKER:'1',SUPABASE_SERVICE_ROLE_KEY:'never-pass-this-fixture-secret',DASHSCOPE_API_KEY:'never-pass-this-wan-fixture-secret'})
 let executor
 const events=()=>readFileSync(join(root,'events.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(e=>e.type==='exec')
 try{
  executor=await localAiExecutor();assert.deepEqual(await executor.available(),{codex:true,wan:false})
  const plan=await executor.execute('understand',{provider:'codex',image},new AbortController().signal)
  assert.equal(plan.ok,true)
  const render=await executor.execute('render',input,new AbortController().signal);assert.equal(render.ok,true)
  assert.ok(render.image.startsWith('data:image/png;base64,'))
  for(const event of events()){assert.equal(event.hasWorkerSecret,false);assert.equal(event.hasWanSecret,false);assert.ok(event.args.includes('features.shell_tool=false'));assert.ok(event.args.includes('never'))}
  writeFileSync(join(root,'config.json'),JSON.stringify({execDelay:5000}))
  const ctrl=new AbortController(),pending=executor.execute('understand',{provider:'codex',image},ctrl.signal)
  const stopped=assert.rejects(pending,error=>error.name==='AbortError')
  const cancelledJob=await until(()=>events()[2])
  ctrl.abort();await stopped
  // The aborted HTTP request rejects before its handler releases the AI slot and removes the job directory.
  await until(()=>!existsSync(cancelledJob.cwd))
 }finally{await executor?.close();for(const key of names){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key]}}
})

test('executor routes Wan through the existing API using the server key and never runs Codex for Wan',async()=>{
 const originalFetch=globalThis.fetch,key='offline-wan-server-key',png=Buffer.alloc(32)
 Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(1024,16);png.writeUInt32BE(1024,20)
 const endpoint='https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
 const imageUrl='https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/mock-remote.png'
 let generations=0,downloads=0,executor
 globalThis.fetch=async(url,options)=>{
  if(url===endpoint){
   generations++;assert.equal(options.headers.Authorization,'Bearer '+key)
   const body=JSON.parse(options.body);assert.equal(body.model,'wan2.7-image-pro')
   assert.equal(body.parameters.n,1)
   return new Response(JSON.stringify({output:{choices:[{message:{content:[{image:imageUrl}]}}]}}))
  }
  if(url===imageUrl){downloads++;assert.equal(new Headers(options.headers).has('Authorization'),false);return new Response(png,{headers:{'Content-Type':'image/png'}})}
  if(String(url).startsWith('http://127.0.0.1:'))return originalFetch(url,options)
  throw new Error('Unexpected external request')
 }
 try{
  executor=await localAiExecutor({wanApiKey:key})
  assert.equal((await executor.available()).wan,true)
  const result=await executor.execute('render',{...input,provider:'wan'},new AbortController().signal)
  assert.equal(result.ok,true,result.error);assert.equal(result.model,'wan2.7-image-pro')
  assert.equal(generations,1);assert.equal(downloads,1)
  assert.ok(!JSON.stringify(result).includes(key))
 }finally{await executor?.close();globalThis.fetch=originalFetch}
})
