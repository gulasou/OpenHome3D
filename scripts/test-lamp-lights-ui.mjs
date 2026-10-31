import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {appUrl,launchBrowser,preparePage} from './lib/browser.mjs'
const browser=await launchBrowser()
try {
  const page=await browser.newPage();await page.setViewport({width:1440,height:1000})
  const errors=await preparePage(page)
  await page.evaluateOnNewDocument(()=>localStorage.setItem('openhome3d',JSON.stringify({version:2,state:{home:{rooms:[{id:'a',name:'灯光测试',type:'living',rect:{x:0,z:0,w:5,d:5},salt:0,partitionHeight:0}],openings:[]},furniture:[]}})))
  await page.goto(appUrl(),{waitUntil:'networkidle0'});await page.waitForSelector('.loading-veil',{hidden:true})
  const id=await page.evaluate(async()=>{
    const {useUI}=await import('/src/ui/uiStore.ts');useUI.getState().setLighting({ambient:.08,intensity:0})
    const s=window.__store.getState();s.addFurniture('builtin:floor-lamp',[0,0]);return window.__store.getState().selectedId
  })
  await page.waitForSelector('[aria-label="灯具亮度 Brightness"]')
  await new Promise(r=>setTimeout(r,700))
  const bright=async()=>page.evaluate(async()=>{
    const image=new Image();image.src=window.__three.get().gl.domElement.toDataURL();await image.decode()
    const c=document.createElement('canvas');c.width=160;c.height=100;const ctx=c.getContext('2d');ctx.drawImage(image,0,0,160,100)
    const pixels=ctx.getImageData(0,0,160,100).data;let total=0
    for(let i=0;i<pixels.length;i+=4)total+=pixels[i]+pixels[i+1]+pixels[i+2]
    return total
  })
  const on=await bright()
  const panorama=()=>page.evaluate(async()=>{
    const {captureTour}=await import('/src/three/panoramaCapture.ts')
    const tour=await captureTour(window.__three,[{id:'a',name:'灯光测试',levelId:'base',levelName:'本层',position:[1.5,1.6,1.5]}],new AbortController().signal,()=>{})
    return tour.nodes[0].image
  })
  const litPanorama=await panorama()
  await mkdir('.local/lamp-lights',{recursive:true});await page.screenshot({path:'.local/lamp-lights/on.png'})
  const toggle=await page.evaluateHandle(()=>[...document.querySelectorAll('label.cbx')].find(el=>el.textContent.includes('灯具开关')))
  await toggle.asElement().click();await toggle.dispose()
  await new Promise(r=>setTimeout(r,300));const off=await bright()
  assert.ok(on>off*1.05,`lamp illuminates scene: ${on} vs ${off}`)
  assert.notEqual(await panorama(),litPanorama,'panorama captures actual lamp illumination')
  await page.screenshot({path:'.local/lamp-lights/off.png'})
  const result=await page.evaluate(async id=>{
    const s=()=>window.__store.getState(),{exportCompleteProject,importCompleteProject}=await import('/src/lib/projectPackage.ts')
    s().undo();const undo=s().furniture[0].light===undefined
    s().setLampLight(id,{enabled:true,intensity:65,color:'#aaccff'})
    s().duplicateDesign();s().setLampLight(id,{enabled:false,intensity:20,color:'#ffeeaa'})
    const first=s().designs[0].id;s().selectDesign(first)
    const expected={...s().furniture[0].light},json=await exportCompleteProject()
    const bad=JSON.parse(json);bad.scene.furniture[0].light.intensity=-1
    let rejected=false;try{await importCompleteProject(JSON.stringify(bad))}catch{rejected=true}
    const unchanged=JSON.stringify(s().furniture[0].light)===JSON.stringify(expected)
    await importCompleteProject(json)
    const restored=JSON.stringify(s().furniture[0].light)===JSON.stringify(expected)
    const layout=s().exportProject();s().importProject(layout)
    const light=s().furniture[0].light
    return {undo,rejected,unchanged,restored,light}
  },id)
  assert.deepEqual(result,{undo:true,rejected:true,unchanged:true,restored:true,light:{enabled:true,intensity:65,color:'#aaccff'}})
  await new Promise(r=>setTimeout(r,500))
  const renders=await page.evaluate(async()=>{
    const gl=window.__three.get().gl,original=gl.render;let count=0
    gl.render=function(...args){count++;return original.apply(this,args)}
    await new Promise(r=>setTimeout(r,600));gl.render=original;return count
  })
  assert.equal(renders,0,'lights retain zero idle draws')
  const walk=await page.evaluateHandle(()=>[...document.querySelectorAll('.topbar button')].find(b=>b.textContent.includes('自由漫游')))
  await walk.asElement().click();await walk.dispose()
  await page.waitForFunction(()=>!!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition)
  assert.equal(await page.evaluate(()=>{let count=0;window.__three.get().scene.traverse(o=>{if(o.name.startsWith('lamp-light:')&&o.intensity===65)count++});return count}),1)
  await page.keyboard.press('Escape')
  assert.deepEqual(errors,[])
  console.log(`Lamp lighting: on/off pixels ${on}/${off}; panorama, walkthrough, history, variants, full/layout save, invalid file rejection and idle rendering passed.`)
} finally {await browser.close()}
