import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

await mkdir('.local/wall-mount',{recursive:true})
const obj = resolve(process.argv[2] || '.local/wall-mount/fixture.obj')
if(!process.argv[2])await writeFile(obj,`v -.1 0 -.05
v .1 0 -.05
v .1 .35 -.05
v -.1 .35 -.05
v -.1 0 .05
v .1 0 .05
v .1 .35 .05
v -.1 .35 .05
f 1 4 3 2
f 5 6 7 8
f 1 2 6 5
f 4 8 7 3
f 1 5 8 4
f 2 3 7 6
`)
const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  const pause=ms=>new Promise(r=>setTimeout(r,ms))
  async function click(text,scope='') {
    const h=await page.evaluateHandle(({text,scope})=>[...document.querySelectorAll(`${scope} button`)].find(b=>b.textContent.includes(text)),{text,scope})
    assert.ok(h.asElement(),text);await h.asElement().click();await h.dispose()
  }
  await page.setViewport({width:1440,height:1000})
  const errors = await preparePage(page)
  await page.evaluateOnNewDocument(()=>{
    window.__previewDraws=0
    for(const method of ['drawElements','drawArrays']) {
      const original=WebGL2RenderingContext.prototype[method]
      WebGL2RenderingContext.prototype[method]=function(...args){
        if(/^(壁挂方向|模型预览)/.test(this.canvas.getAttribute('aria-label')??''))window.__previewDraws++
        return original.apply(this,args)
      }
    }
    if(!localStorage.getItem('openhome3d'))localStorage.setItem('openhome3d',JSON.stringify({version:2,state:{
      home:{rooms:[{id:'r',name:'测试',type:'living',rect:{x:0,z:0,w:6,d:6},partitionHeight:0,salt:0}],openings:[]},furniture:[],
    }}))
  })
  await page.goto(appUrl(),{waitUntil:'networkidle0'})
  await page.waitForSelector('.loading-veil',{hidden:true})
  await page.evaluate(async()=>(await import('/src/ui/uiStore.ts')).useUI.getState().openUpload('add'))
  await page.waitForSelector('.upload-panel input[type=file]')
  await (await page.$('.upload-panel input[type=file]')).uploadFile(obj)
  await page.waitForSelector('.size-line',{timeout:60000})
  const toggle='.wall-mount-controls .cbx'
  assert.equal(await page.$eval(`${toggle} input`,el=>el.checked),false,'new uploads default off, even wall_plant')
  const preview=await page.waitForSelector('canvas[aria-label="模型预览 Model preview"]')
  await preview.scrollIntoView()
  const initialView=await preview.screenshot(),rect=await preview.boundingBox()
  const dragDraws=await page.evaluate(()=>window.__previewDraws)
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down()
  await page.mouse.move(rect.x+rect.width/2+65,rect.y+rect.height/2+20,{steps:5});await page.mouse.up()
  await pause(200)
  const rotatedView=await preview.screenshot()
  if(rotatedView.equals(initialView)) {
    await page.screenshot({path:'.local/wall-mount/preview-drag-failed.png'})
    console.log(await page.evaluate(({rect,dragDraws})=>({rect,dragDraws,draws:window.__previewDraws,target:document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)?.outerHTML.slice(0,300)}),{rect,dragDraws}))
  }
  assert.equal(rotatedView.equals(initialView),false,'drag rotates preview')
  await page.mouse.wheel({deltaY:-180});await pause(200)
  assert.notDeepEqual(await preview.screenshot(),rotatedView,'wheel zooms preview')
  await click('恢复视角');assert.deepEqual(await preview.screenshot(),initialView,'reset restores framing')
  const previewDraws=await page.evaluate(()=>window.__previewDraws);await pause(300)
  assert.equal(await page.evaluate(()=>window.__previewDraws),previewDraws,'ordinary preview stays idle')
  assert.equal(await page.evaluate(()=>window.__store.getState().uploads.length),0,'preview does not add a model')
  await page.screenshot({path:'.local/wall-mount/upload-preview.png'})
  await page.click(toggle)
  await page.waitForSelector('canvas[aria-label^="壁挂方向"]')
  for(let turn=0;turn<4;turn++) {
    await page.screenshot({path:`.local/wall-mount/preview-${turn}.png`})
    await click('旋转 90°')
  }
  await pause(300)
  const draws=await page.evaluate(()=>window.__previewDraws)
  assert.ok(draws>0,'preview drew the model')
  await pause(300)
  assert.equal(await page.evaluate(()=>window.__previewDraws),draws,'preview has no idle draw loop')
  console.log('Upload preview: rotate, zoom, reset, wall directions and idle passed')
  await click('添加模型 Add model')
  await page.waitForSelector('.upload-panel',{hidden:true,timeout:60000})
  console.log('Upload preview: model added')
  assert.equal(await page.$('canvas[aria-label="模型预览 Model preview"]'),null,'upload preview removed on close')
  await page.evaluate(async()=>{
    (await import('/src/ui/uiStore.ts')).useUI.getState().closeModal()
    const id=window.__store.getState().uploads.at(-1).id
    window.__testModelId=id
    window.__store.setState({home:{rooms:[{id:'r',name:'测试',type:'living',rect:{x:0,z:0,w:6,d:6},partitionHeight:0,salt:0}],openings:[]},
      furniture:[{id:'plant',modelId:id,roomId:'r',label:'wall_plant',position:[0,0],rotationY:0,scale:2,params:{},source:'manual'}],selectedId:'plant',activeRoomId:'r',wallHeight:3,cutawayWalls:false})
  })
  const config=()=>page.evaluate(()=>window.__store.getState().uploads.find(m=>m.id===window.__testModelId).wallMountConfig)
  const initial=await config();assert.equal(initial.turn,0)
  await page.waitForFunction(()=>!!window.__three.get().scene.getObjectByName('furniture:plant')?.children[0]?.children.length)
  console.log('Upload preview: scene model ready')
  await click('壁挂设置')
  await page.waitForSelector('dialog canvas')
  await click('旋转 90°','dialog');await click('取消 Cancel','dialog')
  assert.deepEqual(await config(),initial,'cancel leaves settings intact')
  await click('壁挂设置');await page.waitForSelector('dialog canvas')
  await click('旋转 90°','dialog');await click('保存设置','dialog')
  assert.equal((await config()).turn,1)
  await page.evaluate(()=>window.__store.getState().undo());assert.deepEqual(await config(),initial)
  await page.evaluate(()=>window.__store.getState().redo());assert.equal((await config()).turn,1)
  await page.evaluate(()=>window.__store.getState().undo())
  await click('壁挂设置');await page.waitForSelector('dialog canvas')
  await page.click(`dialog ${toggle}`);await click('保存设置','dialog')
  assert.equal(await config(),null,'disable saves on an unmounted model')
  await click('壁挂设置');await page.waitForSelector('dialog .wall-mount-controls')
  await page.click(`dialog ${toggle}`);await page.waitForSelector('dialog canvas');await click('保存设置','dialog')
  assert.deepEqual(await config(),initial,'enable remeasures actual bounds')
  await page.evaluate(async()=>{
    const db=await import('/node_modules/idb-keyval/dist/index.js'),key=`model:${window.__testModelId}`
    window.__savedModelBlob=await db.get(key);await db.del(key)
  })
  await click('壁挂设置');await page.waitForFunction(()=>document.querySelector('dialog [role=alert]')?.textContent.includes('模型文件缺失'))
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent.includes('保存设置')).disabled),true)
  await click('取消 Cancel','dialog');assert.deepEqual(await config(),initial,'failed load leaves settings intact')
  await page.evaluate(async()=>{await (await import('/node_modules/idb-keyval/dist/index.js')).set(`model:${window.__testModelId}`,window.__savedModelBlob)})
  const button=await page.evaluateHandle(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('挂到墙上')))
  assert.ok(button.asElement(),'upload exposes mount action')
  await button.asElement().click();await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(()=>window.__store.getState().mountFurniture('plant',{host:{kind:'room',side:'n'},side:1,offset:3,bottom:1.2})),true)
  await click('壁挂设置');await page.waitForSelector('dialog canvas')
  await page.click(`dialog ${toggle}`);await click('保存设置','dialog')
  await page.waitForFunction(()=>document.querySelector('dialog [role=alert]')?.textContent.includes('先取消'))
  assert.deepEqual(await config(),initial,'mounted model cannot be disabled')
  await click('取消 Cancel','dialog')
  assert.equal(await page.$('canvas[aria-label^="壁挂方向"]'),null,'preview released on close')
  console.log('Upload preview: settings and mount passed')
  await pause(300)
  const rendered=await page.evaluate(async()=>{
    const T=await import('/node_modules/three/build/three.module.js'),r=window.__three.get()
    r.scene.updateMatrixWorld(true)
    const item=r.scene.getObjectByName('furniture:plant'),box=new T.Box3().setFromObject(item.children[0])
    const center=box.getCenter(new T.Vector3()),camera=new T.PerspectiveCamera(45,r.size.width/r.size.height,.01,100)
    camera.position.copy(center).add(new T.Vector3(.7,.25,1.5));camera.lookAt(center);camera.updateMatrixWorld()
    r.gl.render(r.scene,camera)
    const image=r.gl.domElement.toDataURL('image/png');r.invalidate()
    return {image,size:box.getSize(new T.Vector3()).toArray(),bottom:box.min.y,back:box.min.z}
  })
  rendered.size.forEach((v,i)=>assert.ok(Math.abs(v-initial.size[i]*2)<1e-4,'rendered bounds match installation bounds'))
  assert.ok(Math.abs(rendered.bottom-1.2)<1e-4,'rendered bottom matches installation height')
  assert.ok(Math.abs(rendered.back-(-3+.01))<1e-4,'back is 1 cm from wall')
  await writeFile('.local/wall-mount/wall-plant.png',Buffer.from(rendered.image.split(',')[1],'base64'))
  const packed=await page.evaluate(async()=>(await import('/src/lib/projectPackage.ts')).exportCompleteProject())
  const fresh=await browser.createBrowserContext(),imported=await fresh.newPage();const importErrors=await preparePage(imported)
  await imported.goto(appUrl(),{waitUntil:'networkidle0'})
  await imported.evaluate(async packed=>(await import('/src/lib/projectPackage.ts')).importCompleteProject(packed),packed)
  for(const invalid of [{turn:4,size:[1,1,1]},{turn:0,size:[0,1,1]},false]) {
    assert.equal(await imported.evaluate(async({packed,invalid})=>{
      const before=window.__store.getState().furniture,p=JSON.parse(packed);p.models[0].def.wallMountConfig=invalid
      try{await (await import('/src/lib/projectPackage.ts')).importCompleteProject(JSON.stringify(p));return false}
      catch{return window.__store.getState().furniture===before}
    },{packed,invalid}),true,'invalid settings do not replace current project')
  }
  await imported.reload({waitUntil:'networkidle0'})
  assert.deepEqual(await imported.evaluate(()=>{
    const f=window.__store.getState().furniture[0];return {bottom:f.wallMount.bottom,scale:f.scale}
  }),{bottom:1.2,scale:2})
  assert.deepEqual(await imported.evaluate(()=>window.__store.getState().uploads.find(m=>m.id===window.__store.getState().furniture[0].modelId).wallMountConfig),initial)
  assert.deepEqual(errors,[]);assert.deepEqual(importErrors,[])
  console.log(`Upload wall mounting (${process.argv[2]?'real OBJ':'fixture'}): upload, four previews, idle, draft cancel, settings undo/redo, mounted guard, package validation, fresh context and refresh passed`)
} finally {await browser.close()}
