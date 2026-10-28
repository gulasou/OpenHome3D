import assert from 'node:assert/strict'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport({width:1440,height:1000})
  const errors = await preparePage(page)
  await page.goto(appUrl(),{waitUntil:'networkidle0'})
  await page.waitForSelector('.loading-veil',{hidden:true})
  const client=await page.createCDPSession();await client.send('Performance.enable')
  const taskTime=async()=> (await client.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration').value
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  await page.evaluate(()=>{
    const gl=window.__three.get().gl,render=gl.render
    window.__renderCalls=0
    gl.render=function(...args){window.__renderCalls++;return render.apply(this,args)}
  })
  const measure=async mode=>{
    await page.evaluate(mode=>window.__three.get().setFrameloop(mode),mode)
    await sleep(1500)
    await page.evaluate(()=>{window.__renderCalls=0})
    const start=await taskTime();await sleep(2500)
    return {renderCalls:await page.evaluate(()=>window.__renderCalls),mainThreadMs:Math.round(((await taskTime())-start)*1000)}
  }
  const always=await measure('always'),idle=await measure('demand')
  assert.ok(always.renderCalls>10,'baseline actually renders')
  assert.equal(idle.renderCalls,0,'settled scene performs no WebGL rendering')
  await page.click('.topbar button[title="顶视图 Top view"]')
  await sleep(1000)
  assert.ok(await page.evaluate(()=>window.__renderCalls)>0,'preset wakes idle scene')
  assert.ok(await page.evaluate(()=>{const r=window.__three.get();return r.camera.position.y-r.controls.target.y>15}),'preset reaches top')
  await page.evaluate(()=>{const s=window.__store.getState();s.addFurniture('builtin:chair');s.setStructure({wallColor:'#ffaaaa'})})
  await sleep(700)
  const updated=await page.evaluate(()=>window.__three.get().gl.domElement.toDataURL())
  const restored=await page.evaluate(async()=>{
    const runtime=await import('/src/three/runtime.ts')
    const root=window.__three.get(),before=root.camera.position.toArray()
    const capture=await runtime.captureFittedScreenshot(1)
    return {capture:!!capture,pose:root.camera.position.toArray().every((v,i)=>Math.abs(v-before[i])<1e-8)}
  })
  assert.ok(updated.length>1000);assert.deepEqual(restored,{capture:true,pose:true})
  assert.equal((await measure('demand')).renderCalls,0,'returns to idle after edits and screenshot')
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({always,idle}))
  console.log('Idle rendering: no idle draws, preset wake/finish, furniture/material updates and screenshot restoration passed; AI mocked.')
} finally {await browser.close()}
