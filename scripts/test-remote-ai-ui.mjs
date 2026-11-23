import assert from 'node:assert/strict'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { createCloudAccount } from '../.local/cloud-auth/cloud-auth-sdk.mjs'
import { remoteAiService } from './fixtures/remote-ai-service.mjs'
import { runRemoteWorker } from './remote-ai-worker.mjs'
import { startDesktopServer } from '../desktop/server.mjs'
import { launchBrowser } from './lib/browser.mjs'

const config={url:'https://offline-accounts.supabase.co',key:'sb_publishable_offline-public'},password='offline UI password 123',email='remote-ui@example.com'
const service=await remoteAiService(),nativeFetch=globalThis.fetch,output=resolve('.local/remote-ai-ui')
await mkdir(output,{recursive:true})
const memory=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k),remember(){}}}
const account=createCloudAccount(config,memory(),service.fetch)
await account.register({email,password});const user=await account.verify({email,token:'11111111'})
const plan=JSON.parse(await readFile(new URL('./fixtures/plan-precision.json',import.meta.url),'utf8'))
const worker=createClient(config.url,'sb_secret_worker-fixture',{auth:{persistSession:false},global:{fetch:service.fetch}})
const stop=new AbortController();let holding=false,executions=0
const renderProviders=[]
const running=runRemoteWorker(worker,{signal:stop.signal,intervalMs:100,log(){},available:async()=>({codex:true,wan:true}),execute:async(kind,body,signal)=>{
 executions++
 if(kind==='render')renderProviders.push(body.provider)
 if(holding){await new Promise(resolve=>{signal.addEventListener('abort',resolve,{once:true});if(signal.aborted)resolve()});throw new Error('cancelled')}
 return kind==='render'?{ok:true,image:body.image,durationMs:1,model:body.provider==='wan'?'wan2.7-image-pro':'mock remote Codex',aspect:body.aspect}:{ok:true,plan,durationMs:1,engine:'codex'}
}})
globalThis.fetch=(input,init)=>String(input).startsWith(config.url)?service.fetch(input,init):nativeFetch(input,init)
const browser=await launchBrowser();let desktop
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Expose-Headers':'x-supabase-api-version','Access-Control-Allow-Methods':'GET,POST,PUT,DELETE,OPTIONS','Content-Type':'application/json','x-supabase-api-version':'2024-01-01'}
try{
 const dataDir=await mkdtemp(join(tmpdir(),'home3d-remote-ui-'))
 desktop=await startDesktopServer({root:dataDir,dataDir,cloudConfig:config,cloudSdkFile:fileURLToPath(new URL('../.local/cloud-auth/cloud-auth-sdk.mjs',import.meta.url))})
 for(const mode of ['development','desktop']){
  const server=await createServer({configFile:false,root:process.cwd(),mode,cacheDir:join(output,`cache-${mode}`),define:{'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(config.url),'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify(config.key),'import.meta.env.VITE_REMOTE_AI':JSON.stringify('true')},plugins:[react(),{name:'private-desktop-proxy',configureServer(vite){vite.middlewares.use(async(req,res,next)=>{
   if(!req.url.startsWith('/api/auth/')&&!req.url.startsWith('/api/remote-ai/'))return next()
   const chunks=[];for await(const chunk of req)chunks.push(chunk)
   const response=await nativeFetch(desktop.origin+req.url,{method:req.method,headers:{Cookie:desktop.cookie,Origin:desktop.origin,'Content-Type':'application/json'},body:req.method==='GET'?undefined:Buffer.concat(chunks)})
   res.writeHead(response.status,{'Content-Type':'application/json'});res.end(await response.text())
  })}}],server:{host:'127.0.0.1',port:0,strictPort:true}})
  const context=await browser.createBrowserContext()
  try{
   await server.listen();const page=await context.newPage(),errors=[],localAi=[]
   page.on('pageerror',e=>errors.push(String(e)));await page.setViewport({width:1440,height:1000});await page.setRequestInterception(true)
   page.on('request',request=>{
    const url=new URL(request.url())
    if(request.url().startsWith(config.url)){
     if(mode==='desktop'){errors.push('Desktop renderer leaked cloud access');return request.abort()}
     if(request.method()==='OPTIONS')return request.respond({status:204,headers:cors})
     void service.fetch(request.url(),{method:request.method(),headers:request.headers(),body:request.postData()}).then(async response=>request.respond({status:response.status,headers:cors,body:await response.text()}));return
    }
    if(url.pathname.startsWith('/api/ai/')){localAi.push(url.pathname);return request.respond({status:500,body:'Local AI forbidden in remote client'})}
    void request.continue()
   })
   await page.goto(server.resolvedUrls.local[0],{waitUntil:'networkidle0'})
   await page.waitForFunction(()=>!!window.__store&&!!window.__three?.get().controls)
   await page.waitForSelector('.loading-veil',{hidden:true})
   const click=async(text,selector='button')=>{const node=await page.evaluateHandle(({text,selector})=>[...document.querySelectorAll(selector)].find(n=>n.textContent.includes(text)),{text,selector});assert.ok(node.asElement(),text);await node.asElement().click();await node.dispose()}
   await page.click('.ai-btn');await page.waitForFunction(()=>document.querySelector('.ai-warn')?.textContent.includes('登录'))
   assert.equal(await page.$eval('.ai-panel .btn-primary',n=>n.disabled),true)
   await page.keyboard.press('Escape');await page.waitForSelector('.ai-panel',{hidden:true})
   await page.click('.account-toggle');await page.waitForFunction(()=>!document.querySelector('dialog .btn-primary')?.disabled)
   await page.type('[aria-label="邮箱 Email"]',email);await page.type('[aria-label="密码 Password"]',password);await click('登录 Sign in','dialog .btn-primary')
   await page.waitForFunction(()=>document.querySelector('dialog[open]')?.textContent.includes('当前账号'));await click('完成 Done')
   assert.equal(await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('private-refresh')),mode==='development')
   await page.click('.ai-btn');await page.waitForFunction(()=>!document.querySelector('.ai-panel .btn-primary')?.disabled)
   await page.click('.ai-panel .btn-primary');await page.waitForSelector('.ai-compare')
   assert.equal(await page.$eval('[aria-label="渲染模型"] option[value="wan"]',n=>n.disabled),false)
   const wanBefore=renderProviders.filter(p=>p==='wan').length
   await page.select('[aria-label="渲染模型"]','wan')
   await page.waitForFunction(()=>!document.querySelector('.ai-panel .btn-primary')?.disabled)
   await page.click('.ai-panel .btn-primary')
   for(let i=0;renderProviders.filter(p=>p==='wan').length===wanBefore;i++){assert.ok(i<100);await new Promise(r=>setTimeout(r,50))}
   await page.waitForFunction(()=>!!document.querySelector('.ai-compare')&&!document.querySelector('.ai-panel .btn-primary')?.disabled)
   await page.select('[aria-label="渲染模型"]','codex')
   await page.keyboard.press('Escape');await page.waitForSelector('.ai-panel',{hidden:true})
   await click('整宅');await page.waitForSelector('[aria-label="户型识别模型"]')
   const before=await page.evaluate(()=>window.__store.getState().exportProject())
   await page.evaluate(()=>{const c=document.createElement('canvas');c.width=1200;c.height=900;c.getContext('2d').fillRect(0,0,1200,900);c.toBlob(blob=>{const input=document.querySelector('input[accept="image/png,image/jpeg"]'),data=new DataTransfer();data.items.add(new File([blob],'mock-plan.png',{type:'image/png'}));input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}))},'image/png')})
   const review='dialog[aria-label="户型解析核对 Plan review"][open]'
   await page.waitForSelector(review);assert.equal(await page.evaluate(()=>window.__store.getState().exportProject()),before)
   await page.screenshot({path:join(output,`${mode}-plan-review.png`)})
   await page.keyboard.press('Escape');await page.waitForSelector(review,{hidden:true})
   assert.equal(await page.evaluate(()=>window.__store.getState().exportProject()),before)
   holding=true
   const id=randomUUID();await account.remoteAi.reserve({userId:user.id,id,kind:'render'});await account.remoteAi.upload({userId:user.id,id,json:JSON.stringify({provider:'codex',image:'data:image/png;base64,iVBORw0KGgo=',prompt:'held',images:[],aspect:'3:2'})});await account.remoteAi.submit({userId:user.id,id})
   await page.click('.ai-btn');await page.waitForFunction(()=>!document.querySelector('.ai-panel .btn-primary')?.disabled);await page.click('.ai-panel .btn-primary')
   await page.waitForFunction(()=>document.querySelector('.ai-warn.error')?.textContent.includes('上一个 AI 任务'))
   await click('取消我的渲染任务','.ai-panel button')
   for(let i=0;i<100;i++){const state=await account.remoteAi.get({userId:user.id,id});if(state.status==='cancelled')break;assert.ok(i<99);await new Promise(r=>setTimeout(r,30))}
   holding=false
   await page.screenshot({path:join(output,`${mode}-remote-render.png`)})
   assert.deepEqual(localAi,[]);assert.deepEqual(errors,[])
   console.log(`Remote AI UI ${mode}: login required, render, plan review/cancel, previous-task cancellation, no local AI and no desktop token leakage passed`)
  }finally{holding=false;await context.close();await server.close()}
 }
 assert.ok(executions>=6);assert.ok(renderProviders.includes('codex'));assert.ok(renderProviders.includes('wan'))
}finally{stop.abort();await running;await desktop?.close();account.close();await browser.close();globalThis.fetch=nativeFetch;await service.close()}
