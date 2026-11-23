import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { parseEnv } from 'node:util'
import { listPackage, extractFile } from '@electron/asar'
import puppeteer from 'puppeteer-core'

const root=resolve('.local/remote-ai-installer/win-unpacked'),archive=join(root,'resources/app.asar')
const files=listPackage(archive),secret=parseEnv(readFileSync('.env.worker.local','utf8')).SUPABASE_SERVICE_ROLE_KEY
assert.ok(secret&&!readFileSync(archive).includes(Buffer.from(secret)))
assert.ok(!files.some(p=>/(?:^|[\\/])(?:\.env[^\\/]*|auth\.json|cloud-auth\.bin|remote-ai-worker\.mjs)$/.test(p)))
const accountConfig=JSON.parse(extractFile(archive,join('dist','account-config.json')))
assert.ok(accountConfig.key.startsWith('sb_publishable_'))
const accountHost=new URL(accountConfig.url).hostname
const tunnels=[]
const proxy=createServer()
proxy.on('connect',(request,socket)=>{
 tunnels.push(request.url)
 // Observe the proxy route without sending registration data upstream.
 socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
})
proxy.listen(0,'127.0.0.1')
await once(proxy,'listening')
const env={...process.env,HOME3D_DESKTOP_DATA_DIR:mkdtempSync(join(tmpdir(),'home3d-remote-package-'))};delete env.ELECTRON_RUN_AS_NODE
const child=spawn(join(root,'OpenHome3D.exe'),['--remote-debugging-port=0',`--proxy-server=http://127.0.0.1:${proxy.address().port}`],{env,windowsHide:true,stdio:['ignore','ignore','pipe']})
let browser
try{
 const endpoint=await new Promise((resolve,reject)=>{let text='';const timer=setTimeout(()=>reject(new Error('Packaged desktop startup timed out')),30000)
  child.on('error',error=>{clearTimeout(timer);reject(error)});child.on('exit',()=>{clearTimeout(timer);reject(new Error('Packaged desktop exited'))})
  child.stderr.on('data',chunk=>{text+=chunk;const match=text.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(match){clearTimeout(timer);resolve(match[1])}})
 })
 browser=await puppeteer.connect({browserWSEndpoint:endpoint,defaultViewport:null})
 let page
 for(let i=0;i<200;i++){page=(await browser.pages()).find(p=>p.url().startsWith('http://127.0.0.1:'));if(page)break;await new Promise(r=>setTimeout(r,50))}
 assert.ok(page)
 await page.waitForSelector('.ai-btn',{timeout:30000})
 await page.waitForSelector('.loading-veil',{hidden:true,timeout:45000})
 assert.equal(await page.evaluate(()=>typeof window.require),'undefined')
 const local=[];page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/ai/'))local.push(r.url())})
 await page.click('.ai-btn')
 await page.waitForFunction(()=>document.querySelector('.ai-warn')?.textContent.includes('登录'),{timeout:15000})
 assert.equal(await page.$eval('.ai-panel .btn-primary',n=>n.disabled),true)
 assert.match(await page.$eval('.remote-ai-controls',n=>n.textContent),/无需本机配置 Codex/)
 assert.deepEqual(local,[])
 tunnels.length=0
 const registration=await page.evaluate(async()=>{
  const response=await fetch('/api/auth/register',{
   method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({email:'proxy-test@example.com',password:'test-password'}),
  })
  return {status:response.status,code:(await response.json()).code}
 })
 assert.deepEqual(registration,{status:503,code:'network_error'})
 assert.ok(tunnels.includes(`${accountHost}:443`),'registration must use the Chromium proxy')
 mkdirSync(resolve('.local/remote-ai-ui'),{recursive:true});await page.screenshot({path:resolve('.local/remote-ai-ui/packaged-client.png')})
 console.log('Packaged remote client: login gate, Chromium proxy for registration, sandbox and package contents passed; no real AI or email.')
}catch(error){console.error('Packaged remote check:',error.message);throw error}
finally{
 browser?.disconnect()
 if(child.exitCode===null){const exited=once(child,'exit');child.kill();await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,5000))])}
 proxy.close()
}
