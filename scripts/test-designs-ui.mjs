import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const browser=await launchBrowser()
const setup=async page=>{
  await page.setViewport({width:1440,height:1000})
  const errors=await preparePage(page)
  await page.evaluateOnNewDocument(()=>{
    if (!localStorage.getItem('openhome3d')) localStorage.setItem('openhome3d',JSON.stringify({version:2,state:{
      home:{rooms:[{id:'a',name:'客厅',type:'living',rect:{x:0,z:0,w:7,d:7},salt:0,partitionHeight:0}],openings:[]},furniture:[],
    }}))
  })
  await page.goto(appUrl(),{waitUntil:'networkidle0'})
  await page.waitForSelector('.loading-veil',{hidden:true})
  return errors
}
const clickText=async(page,text)=>{
  const button=await page.evaluateHandle(text=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(text)),text)
  assert.ok(button.asElement(),text); await button.asElement().click(); await button.dispose()
}
try {
  const page=await browser.newPage(), errors=await setup(page)
  await page.evaluate(async()=>{
    const {allModels}=await import('/src/models/registry.ts'),{set}=await import('/node_modules/idb-keyval/dist/index.js')
    const {prepareWallTexture,rememberWallTexture}=await import('/src/lib/wallTexture.ts')
    const s=()=>window.__store.getState()
    const def=allModels().find(m=>m.kind==='glb'&&m.type==='SEATING'),blob=await(await fetch(def.file)).blob()
    const upload={...def,id:'upload:compare',name:'方案 A 的上传椅子',brand:'MY UPLOADS',kind:'upload'};delete upload.file
    await set('model:upload:compare',blob);s().addUpload(upload);s().addFurniture(upload.id,[0,0])
    const canvas=document.createElement('canvas');canvas.width=64;canvas.height=32
    const ctx=canvas.getContext('2d');ctx.fillStyle='#dd8844';ctx.fillRect(0,0,64,32);ctx.fillStyle='#333333';ctx.fillRect(0,0,32,16)
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
    const prepared=await prepareWallTexture(new File([image],'checker.png',{type:'image/png'}))
    await set('wall-texture:compare',prepared.data);rememberWallTexture('wall-texture:compare',prepared)
    await set(`refphoto:${s().selectedId}:0`,image)
    s().setWallTexture({key:'wall-texture:compare',widthM:1.5})
    s().setRoomFinish('a',{floorTexture:{key:'wall-texture:compare',widthM:2},wallColor:'#aa6633'})
    s().select(null)
  })
  await clickText(page,'复制为新方案')
  const ids=await page.evaluate(()=>window.__store.getState().designs.map(d=>d.id))
  assert.equal(ids.length,2)
  // Both copies still share the same home and texture reference: switching alone must invalidate this upload.
  await clickText(page,'显示 Display')
  await page.evaluate(async()=>{
    const original=HTMLImageElement.prototype.decode
    let release; const gate=new Promise(resolve=>{release=resolve})
    window.__releaseDesignImage=()=>{HTMLImageElement.prototype.decode=original;release()}
    HTMLImageElement.prototype.decode=function(){
      const decoding=original.call(this)
      if(this.src.startsWith('blob:')) {window.__designDecodeStarted=true;return decoding.then(()=>gate)}
      return decoding
    }
    const {get}=await import('/node_modules/idb-keyval/dist/index.js')
    const blob=await(await fetch(await get('wall-texture:compare'))).blob(),transfer=new DataTransfer()
    transfer.items.add(new File([blob],'replacement.jpg',{type:'image/jpeg'}))
    const input=document.querySelector('[aria-label="上传墙面贴图"]');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}))
  })
  await page.waitForFunction(()=>window.__designDecodeStarted)
  await page.evaluate(id=>{window.__store.getState().selectDesign(id);window.__releaseDesignImage()},ids[0])
  await page.waitForFunction(()=>!document.querySelector('.wall-texture-control [role="status"]'))
  assert.equal(await page.evaluate(()=>window.__store.getState().wallTexture.key),'wall-texture:compare','late upload cannot paint another variant')
  await page.click(`[data-design="${ids[1]}"]`)
  await page.evaluate(()=>{
    const s=()=>window.__store.getState()
    for(const f of s().furniture) s().removeFurniture(f.id)
    s().addFurniture('builtin:sofa',[1,1]);s().select(null)
    s().setWallTexture(null);s().setStructure({wallColor:'#77aacc',floorColor:'#aacc99'})
    s().resetRoomFinish('a','floor');s().resetRoomFinish('a','wall')
  })
  const inspect=()=>page.evaluate(()=>{const s=window.__store.getState();return{active:s.activeDesignId,model:s.furniture[0].modelId,wall:s.wallColor,texture:s.wallTexture,finishes:s.roomFinishes}})
  const b=await inspect()
  const camera=await page.evaluate(()=>window.__three.get().camera.position.toArray())
  await page.click(`[data-design="${ids[0]}"]`)
  assert.equal((await inspect()).model,'upload:compare');assert.equal((await inspect()).texture.widthM,1.5)
  const afterCamera=await page.evaluate(()=>window.__three.get().camera.position.toArray())
  assert.ok(camera.every((v,i)=>Math.abs(v-afterCamera[i])<1e-5),'switch preserves comparison camera')
  await page.$eval('[aria-label="当前装修方案名称"]',el=>el.select())
  await page.type('[aria-label="当前装修方案名称"]','自然木色');await page.keyboard.press('Enter')
  await page.click(`[data-design="${ids[1]}"]`)
  assert.deepEqual(await inspect(),b)
  const json=await page.evaluate(async()=>await(await import('/src/lib/projectPackage.ts')).exportCompleteProject())
  const packed=JSON.parse(json)
  assert.equal(packed.models.length,1,'inactive upload packed exactly once')
  assert.equal(packed.designs.items.length,2)
  assert.equal(packed.photos.length,1,'inactive instance photo included')
  const context=await browser.createBrowserContext(), reopened=await context.newPage(), otherErrors=await setup(reopened)
  // Malformed inactive variants must not change the open scene or write any resources.
  for (const mutate of [p=>p.designs.items[0].scene.furniture[0].position=[null,0],p=>p.designs.items[0].wallTexture.image='bad image',p=>p.designs.items[1].id=p.designs.items[0].id,p=>p.designs.activeId='missing']) {
    const bad=structuredClone(packed);mutate(bad)
    assert.equal(await reopened.evaluate(async json=>{
      const s=window.__store.getState(),before=s.exportProject(),{keys}=await import('/node_modules/idb-keyval/dist/index.js'),count=(await keys()).length
      try { await(await import('/src/lib/projectPackage.ts')).importCompleteProject(json);return false } catch {
        return window.__store.getState().exportProject()===before&&(await keys()).length===count
      }
    },JSON.stringify(bad)),true,'invalid inactive variant is atomic')
  }
  await reopened.evaluate(async json=>await(await import('/src/lib/projectPackage.ts')).importCompleteProject(json),json)
  await reopened.reload({waitUntil:'networkidle0'});await reopened.waitForSelector('.loading-veil',{hidden:true})
  assert.equal(await reopened.evaluate(()=>window.__store.getState().furniture[0].modelId),'builtin:sofa')
  await reopened.click(`[data-design="${ids[0]}"]`)
  await reopened.waitForFunction(()=>window.__store.getState().furniture[0].modelId.startsWith('upload:'))
  assert.deepEqual(await reopened.evaluate(async()=>{
    const s=window.__store.getState(),{get}=await import('/node_modules/idb-keyval/dist/index.js'),{loadWallTexture}=await import('/src/lib/wallTexture.ts')
    return {name:s.designs[0].name,model:(await get(`model:${s.furniture[0].modelId}`)) instanceof Blob,
      photo:(await get(`refphoto:${s.furniture[0].id}:0`)) instanceof Blob,
      texture:!!(await loadWallTexture(s.wallTexture.key)).data, width:s.roomFinishes.a.floorTexture.widthM}
  }),{name:'自然木色',model:true,photo:true,texture:true,width:2},'inactive upload, photo and finishes restored in clean browser')
  await clickText(reopened,'删除当前方案');await clickText(reopened,'取消')
  assert.equal(await reopened.evaluate(()=>window.__store.getState().designs.length),2)
  await clickText(reopened,'删除当前方案');await clickText(reopened,'确认删除')
  assert.equal(await reopened.evaluate(()=>window.__store.getState().designs.length),1)
  await reopened.click('.topbar button[title*="Undo"]')
  assert.equal(await reopened.evaluate(()=>window.__store.getState().designs.length),2)
  await reopened.waitForFunction(()=>!!window.__three?.get().scene)
  await new Promise(resolve=>setTimeout(resolve,800))
  await mkdir('.local/designs',{recursive:true})
  await reopened.screenshot({path:'.local/designs/desktop.png'})
  assert.deepEqual(errors,[]);assert.deepEqual(otherErrors,[])
  await context.close()
  console.log('Design desktop UI: duplicate/edit/switch/rename, fixed camera, refresh, delete/undo, inactive assets across browsers, invalid import isolation passed; AI mocked.')
} finally { await browser.close() }
