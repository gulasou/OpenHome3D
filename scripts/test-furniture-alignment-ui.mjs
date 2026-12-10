import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport({width:1440,height:1000})
  const errors = await preparePage(page)
  await page.evaluateOnNewDocument(() => {
    if (!localStorage.getItem('openhome3d')) localStorage.setItem('openhome3d',JSON.stringify({version:2,state:{
      home:{rooms:[{id:'a',name:'客厅',type:'living',rect:{x:0,z:0,w:8,d:8},salt:0,partitionHeight:0}],openings:[]},furniture:[],
    }}))
  })
  await page.goto(appUrl(),{waitUntil:'networkidle0'})
  await page.waitForSelector('.loading-veil',{hidden:true})
  const ids = await page.evaluate(() => {
    const s=()=>window.__store.getState()
    s().addFurniture('builtin:sofa',[1,1]); const reference=s().selectedId
    s().addFurniture('builtin:coffee-table',[-2,-2]); const selected=s().selectedId
    s().rotateFurniture(selected,Math.PI/4)
    return {reference,selected}
  })
  await page.waitForSelector('[aria-label="家具对齐参照"]')
  assert.equal(await page.$$eval('[data-align]',buttons=>buttons.length),2,'room only offers centering')
  await page.select('[aria-label="家具对齐参照"]',ids.reference)
  assert.equal(await page.$$eval('[data-align]',buttons=>buttons.length),6,'furniture offers six alignments')
  await page.click('[data-align="left"]')
  const state = () => page.evaluate(() => window.__store.getState().furniture)
  const aligned=(await state()).find(f=>f.id===ids.selected)
  const expected=1-2.3/2+(1.2+.6)*Math.SQRT1_2/2
  assert.ok(Math.abs(aligned.position[0]-expected)<1e-8,'rotated table left edge matches sofa')
  assert.equal(aligned.position[1],-2)
  await page.click('.topbar button[title*="Undo"]')
  assert.deepEqual((await state()).find(f=>f.id===ids.selected).position,[-2,-2])
  await page.click('.topbar button[title*="Redo"]')
  assert.deepEqual((await state()).find(f=>f.id===ids.selected).position,aligned.position)
  await page.click('[data-align="bottom"]')
  await page.evaluate(() => window.__store.getState().removeFurniture(window.__store.getState().furniture.find(f=>f.modelId==='builtin:sofa').id))
  assert.equal(await page.$eval('[aria-label="家具对齐参照"]',el=>el.value),'','deleted reference falls back to room')
  await page.click('[data-align="centerX"]'); await page.click('[data-align="centerZ"]')
  assert.deepEqual((await state())[0].position,[0,0])
  // Full project codec and refresh retain transforms without adding any alignment fields.
  await page.evaluate(async () => {
    const {exportCompleteProject,importCompleteProject}=await import('/src/lib/projectPackage.ts')
    const packed=await exportCompleteProject()
    window.__store.getState().moveFurniture(window.__store.getState().furniture[0].id,1,1)
    await importCompleteProject(packed)
  })
  assert.deepEqual((await state())[0].position,[0,0])
  await page.reload({waitUntil:'networkidle0'}); await page.waitForSelector('.loading-veil',{hidden:true})
  assert.deepEqual((await state())[0].position,[0,0])
  await page.evaluate(() => window.__store.getState().select(window.__store.getState().furniture[0].id))
  await page.waitForSelector('.furniture-alignment')
  await page.$eval('.furniture-alignment',el=>el.scrollIntoView({block:'center'}))
  await mkdir('.local/furniture-alignment',{recursive:true})
  await page.screenshot({path:'.local/furniture-alignment/desktop.png'})
  const stack = await page.evaluate(() => {
    const s = () => window.__store.getState()
    s().removeFurniture(s().furniture[0].id)
    s().addFurniture('kenney:kitchen-cabinet',[1,0]); const cabinet = s().selectedId
    s().addFurniture('kenney:kitchen-stove',[-1,0]); return { cabinet, stove: s().selectedId }
  })
  const stackButton = await page.waitForSelector('button::-p-text(放到家具上)')
  await stackButton.click()
  await page.waitForFunction(id => window.__three.get().scene.getObjectByName('furniture:'+id)?.getObjectByProperty('isMesh',true),{},stack.cabinet)
  const screenCenter = id => page.evaluate(async id => {
    const { scene, camera, gl } = window.__three.get()
    const T = await import('/node_modules/three/build/three.module.js')
    const center = new T.Box3().setFromObject(scene.getObjectByName('furniture:'+id).children[0]).getCenter(new T.Vector3()).project(camera)
    const box = gl.domElement.getBoundingClientRect()
    return [box.left+(center.x+1)*box.width/2,box.top+(1-center.y)*box.height/2]
  },id)
  await page.mouse.click(...await screenCenter(stack.cabinet))
  const verifyStack = async () => page.waitForFunction(async () => {
    const {furniture} = window.__store.getState(), stove = furniture.find(f => f.modelId === 'kenney:kitchen-stove')
    if (!stove?.supportId) return false
    const {scene} = window.__three.get()
    const top = scene.getObjectByName('furniture:'+stove.id), base = scene.getObjectByName('furniture:'+stove.supportId)
    if (!top || !base) return false
    const T = await import('/node_modules/three/build/three.module.js')
    scene.updateMatrixWorld(true)
    const box = obj => new T.Box3().setFromObject(obj.children[0])
    const a = box(top), b = box(base)
    return Math.abs(a.min.y-b.max.y)<.005 && Math.abs(top.position.x-stove.position[0])<.001 && Math.abs(top.position.z-stove.position[1])<.001
  })
  await verifyStack()
  await page.evaluate(({cabinet}) => {
    const s = window.__store.getState()
    s.moveFurniture(cabinet,0,1); s.setFurnitureDimensions(cabinet,[1,.91,1])
  },stack)
  await verifyStack()
  await page.waitForFunction(id => {
    const base = window.__three.get().scene.getObjectByName('furniture:'+id)
    const top = window.__three.get().scene.getObjectByName('furniture:'+window.__store.getState().furniture.find(f=>f.supportId===id)?.id)
    return base?.position.z === 1 && Math.abs(top?.parent.position.y - .91) < .001
  },{},stack.cabinet)
  const [x,z] = await screenCenter(stack.stove)
  await page.mouse.move(x,z); await page.mouse.down()
  await page.mouse.move(x+12,z,{steps:5}); await page.mouse.up()
  const topState = async () => (await state()).find(f => f.id === stack.stove)
  const dragged = await topState()
  assert.ok(dragged.supportOffset?.some(v => Math.abs(v)>.001),'drag moves the stove on the cabinet')
  assert.deepEqual((await state()).find(f=>f.id===stack.cabinet).position,[0,1])
  await page.keyboard.press(dragged.supportOffset[0] > 0 ? 'ArrowLeft' : 'ArrowRight')
  const adjusted = await topState()
  assert.notDeepEqual(adjusted.position,dragged.position,'arrow nudge on worktop')
  await verifyStack()
  await page.evaluate(async () => {
    const pkg = await import('/src/lib/projectPackage.ts')
    await pkg.importCompleteProject(await pkg.exportCompleteProject())
  })
  await verifyStack()
  const restored = (await state()).find(f=>f.modelId==='kenney:kitchen-stove')
  assert.notEqual(restored.supportId,stack.cabinet,'import remaps the support reference')
  assert.deepEqual(restored.position,adjusted.position)
  assert.deepEqual(restored.supportOffset,adjusted.supportOffset)
  await page.reload({waitUntil:'networkidle0'})
  await verifyStack()
  assert.deepEqual((await state()).find(f=>f.id===restored.id).position,adjusted.position)
  await page.evaluate(id=>window.__store.getState().select(id),restored.id)
  await page.click('button::-p-text(移回地面)')
  assert.equal((await state()).find(f=>f.id===restored.id).supportId,undefined)
  assert.deepEqual(errors,[])
  console.log('Furniture UI: alignment, cabinet picking, actual stove/cabinet contact, moving, resizing, project ID remapping, reload and detach passed.')
} finally { await browser.close() }
