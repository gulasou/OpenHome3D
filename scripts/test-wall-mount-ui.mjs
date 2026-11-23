import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const output = resolve('.local/wall-mount'); await mkdir(output, { recursive:true })
const fixture=JSON.parse(await readFile(new URL('./fixtures/plan-precision.json',import.meta.url),'utf8'))
const browser = await launchBrowser(), context = await browser.createBrowserContext(), page = await context.newPage()
const pause = ms => new Promise(r=>setTimeout(r,ms))
async function click(text) {
  const h=await page.evaluateHandle(text=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(text)),text)
  assert.ok(h.asElement(),text);await h.asElement().click();await h.dispose()
}
const state = () => page.evaluate(()=>window.__store.getState().furniture)
async function point(x,y,z) {
  return page.evaluate(async p=>{
    const {Vector3}=await import('/node_modules/three/build/three.module.js'),root=window.__three.get(),v=new Vector3(...p).project(root.camera),r=root.gl.domElement.getBoundingClientRect()
    return {x:r.left+(v.x+1)*r.width/2,y:r.top+(1-v.y)*r.height/2}
  },[x,y,z])
}
try {
  await page.setViewport({width:1440,height:1000})
  let aiWrites=0
  const errors=await preparePage(page,r=>{if(r.method()!=='GET')aiWrites++;return r.respond({status:200,contentType:'application/json',body:JSON.stringify({ok:true,codex:{available:true},busy:false})})})
  await page.goto(appUrl(),{waitUntil:'networkidle0'});await page.waitForSelector('.loading-veil',{hidden:true})
  await page.evaluate(()=>window.__store.setState({ home:{rooms:[{id:'r',name:'壁挂测试',type:'living',rect:{x:0,z:0,w:6,d:6},partitionHeight:0,salt:0}],openings:[]},furniture:[{id:'tv',modelId:'builtin:tv',roomId:'r',label:'TV',position:[0,0],rotationY:0,scale:1,params:{Width:1.1},source:'manual'}],activeRoomId:'r',selectedId:'tv',planTab:'room',wallHeight:3,wallTexture:null,floorTexture:null }))
  await pause(800)
  await page.evaluate(()=>{const r=window.__three.get();r.controls.target.set(0,1.5,-3);r.camera.position.set(0,1.5,2);r.camera.zoom=100;r.camera.updateProjectionMatrix();r.controls.update()})
  await pause(150)
  const before=await state()
  await click('挂到墙上');const p=await point(0,1.5,-3);await page.mouse.move(p.x,p.y)
  await page.waitForFunction(()=>document.querySelector('.wall-mount-message')?.textContent.includes('点击安装'))
  assert.deepEqual(await state(),before,'preview does not write furniture')
  await page.keyboard.press('Escape');assert.deepEqual(await state(),before)
  await click('挂到墙上');await page.mouse.move(p.x,p.y);await page.mouse.click(p.x,p.y)
  await page.waitForFunction(()=>!!window.__store.getState().furniture[0].wallMount)
  assert.equal(await page.$('.wall-mount-message'),null)
  assert.equal(await page.$('[title="左转 15° Rotate left"]'),null)
  const mounted=await state()
  assert.ok(Math.abs(mounted[0].wallMount.bottom-(1.5-1.1*9/32))<.02)
  // Arrow keys move in the wall plane, including walls whose tangent is world Z.
  const blur=()=>page.evaluate(()=>document.activeElement?.blur())
  const grid=await page.evaluate(()=>window.__store.getState().moveGrid)
  for(const side of ['n','s','w','e']) {
    assert.equal(await page.evaluate(side=>window.__store.getState().mountFurniture('tv',{host:{kind:'room',side},side:1,offset:3,bottom:1.2}),side),true)
    await blur()
    const start=(await state())[0]
    await page.keyboard.press('ArrowRight')
    const right=(await state())[0]
    assert.ok(Math.abs(right.position[0]-start.position[0]-Math.cos(start.rotationY)*grid)<1e-6)
    assert.ok(Math.abs(right.position[1]-start.position[1]+Math.sin(start.rotationY)*grid)<1e-6)
    assert.equal(right.wallMount.bottom,1.2)
    await page.keyboard.press('ArrowLeft')
    const left=(await state())[0]
    assert.ok(left.position.every((v,i)=>Math.abs(v-start.position[i])<1e-6))
    await page.keyboard.press('ArrowUp')
    assert.ok(Math.abs((await state())[0].wallMount.bottom-1.2-grid)<1e-6)
    await page.keyboard.press('ArrowDown')
    assert.ok(Math.abs((await state())[0].wallMount.bottom-1.2)<1e-6)
  }
  await page.evaluate(mount=>window.__store.getState().mountFurniture('tv',mount),mounted[0].wallMount)
  await blur()
  const beforeKeys=await state()
  await page.keyboard.down('ArrowUp');await page.keyboard.down('ArrowUp');await page.keyboard.down('ArrowUp');await page.keyboard.up('ArrowUp')
  const afterKeys=await state()
  assert.ok(Math.abs(afterKeys[0].wallMount.bottom-beforeKeys[0].wallMount.bottom-3*grid)<1e-6)
  await page.click('.topbar button[title*="Undo"]');assert.deepEqual(await state(),beforeKeys,'held key is one undo step')
  await page.click('.topbar button[title*="Redo"]');assert.deepEqual(await state(),afterKeys)
  await page.click('.topbar button[title*="Undo"]')
  await click('重新选墙');await page.keyboard.press('ArrowUp');assert.deepEqual(await state(),beforeKeys,'installation preview blocks arrows');await page.keyboard.press('Escape')
  await page.focus('[aria-label="底部离地高度（米）"]');await page.keyboard.press('ArrowLeft');assert.deepEqual(await state(),beforeKeys,'inputs keep arrow keys')
  await blur()
  const beforeModal=await state()
  await page.evaluate(async()=>{(await import('/src/ui/uiStore.ts')).useUI.getState().openModal({kind:'add'})})
  await page.waitForSelector('[data-modal]');await page.keyboard.press('ArrowUp');assert.deepEqual(await state(),beforeModal,'modal blocks background movement')
  await page.keyboard.press('Escape')
  await page.evaluate(()=>window.__store.getState().mountFurniture('tv',{host:{kind:'room',side:'n'},side:1,offset:.56,bottom:0}))
  await blur()
  const edge=await state()
  await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowDown');assert.deepEqual(await state(),edge,'wall edge and floor reject movement')
  await page.evaluate(mount=>window.__store.getState().mountFurniture('tv',mount),mounted[0].wallMount)
  const height=await page.$('[aria-label="底部离地高度（米）"]')
  await height.click({clickCount:3});await page.keyboard.press('Backspace');await height.type('1.8');await page.keyboard.press('Enter')
  await page.waitForFunction(()=>window.__store.getState().furniture[0].wallMount.bottom===1.8)
  const start=await point(0,2,-2.97),end=await point(.5,2,-2.97)
  await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:8});await page.mouse.up()
  await page.waitForFunction(()=>window.__store.getState().furniture[0].wallMount.offset>3.3)
  await page.click('.topbar button[title*="Undo"]');await pause(100)
  assert.ok(Math.abs((await state())[0].wallMount.offset-3)<.02,'one drag is one undo step')
  await page.click('.topbar button[title*="Redo"]')
  await page.screenshot({path:resolve(output,'tv-mounted.png')})
  const view=await page.evaluate(()=>{const o=window.__three.get().scene.getObjectByName('furniture:tv');let meshes=0;o.traverse(n=>{if(n.isMesh&&n.material.type==='MeshStandardMaterial')meshes++});return {meshes,y:o.position.y,rotation:o.rotation.y}})
  assert.equal(view.meshes,1,'wall TV has only the screen, without stand');assert.equal(view.y,1.8)
  const beforeUnmount=await state()
  await click('取消壁挂')
  await page.waitForFunction(()=>!window.__store.getState().furniture[0].wallMount)
  const unmounted=await state()
  assert.ok(unmounted[0].position[1]>beforeUnmount[0].position[1]+.1,'restore stand without pushing it through the wall')
  await page.waitForFunction(()=>{let n=0;window.__three.get().scene.getObjectByName('furniture:tv').traverse(o=>{if(o.isMesh&&o.material.type==='MeshStandardMaterial')n++});return n===3})
  await page.click('.topbar button[title*="Undo"]');assert.deepEqual(await state(),beforeUnmount)
  await page.click('.topbar button[title*="Redo"]');assert.deepEqual(await state(),unmounted)
  await page.click('.topbar button[title*="Undo"]')
  const packed=await page.evaluate(async()=> (await import('/src/lib/projectPackage.ts')).exportCompleteProject())
  const original=await state()
  await page.reload({waitUntil:'networkidle0'});await page.waitForSelector('.loading-veil',{hidden:true});assert.deepEqual(await state(),original)
  const other=await browser.createBrowserContext(), imported=await other.newPage()
  try {
    const failures=await preparePage(imported);await imported.goto(appUrl(),{waitUntil:'networkidle0'});await imported.waitForSelector('.loading-veil',{hidden:true})
    await imported.evaluate(async data=>(await import('/src/lib/projectPackage.ts')).importCompleteProject(data),packed)
    assert.deepEqual((await imported.evaluate(()=>window.__store.getState().furniture))[0].wallMount,original[0].wallMount)
    for(const invalid of [{host:{kind:'wall',wallId:'missing'},side:1,offset:1,bottom:1},{...original[0].wallMount,bottom:99},null]) {
      assert.equal(await imported.evaluate(async ({packed,invalid})=>{const s=window.__store.getState(),f=s.furniture,p=JSON.parse(packed);p.scene.furniture[0].wallMount=invalid;try{await (await import('/src/lib/projectPackage.ts')).importCompleteProject(JSON.stringify(p));return false}catch{return window.__store.getState().furniture===f}},{packed,invalid}),true)
    }
    assert.deepEqual(failures,[])
  } finally {await other.close()}
  // Inspect every supported GLB front using the actual renderer and measured fitted bounds.
  await page.evaluate(async()=>{
    const {WALL_MODELS,mountPose}=await import('/src/gen/wallMount.ts'),s=window.__store.getState()
    const home={rooms:[{id:'r',name:'模型方向',type:'living',rect:{x:0,z:0,w:16,d:6},partitionHeight:0,salt:0}],openings:[]}
    const furniture=Object.keys(WALL_MODELS).map((modelId,i)=>mountPose(home,{id:'model-'+i,modelId,roomId:'r',label:modelId,position:[0,0],rotationY:0,scale:1,params:{Width:1.1},wallMount:{host:{kind:'room',side:'n'},side:1,offset:1+i*1.8,bottom:1}},3))
    window.__store.setState({home,furniture,selectedId:null,activeRoomId:'r',cutawayWalls:true})
  })
  await page.waitForFunction(()=>{let n=0;window.__three.get().scene.traverse(o=>{if(o.name.startsWith('furniture:model-')){let m=0;o.traverse(x=>{if(x.isMesh)m++});if(m)n++}});return n===8})
  await pause(800)
  await page.evaluate(()=>{const r=window.__three.get();r.controls.target.set(0,1.5,-3);r.camera.position.set(0,1.5,2);r.camera.zoom=65;r.camera.updateProjectionMatrix();r.controls.update()})
  await pause(150);await page.screenshot({path:resolve(output,'model-fronts.png')})
  await page.evaluate(()=>window.__store.setState({cutawayWalls:true}))
  await click('自由漫游');await page.waitForFunction(()=>!!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition,{timeout:60000})
  assert.equal(await page.evaluate(()=>window.__three.get().scene.getObjectByName('furniture:model-0').position.y),1)
  await page.keyboard.press('Escape')
  const capture=await page.evaluate(async()=>{
    const {generatePanoramaTour}=await import('/src/three/runtime.ts'),{tourRooms,suggestViewpoint}=await import('/src/lib/panorama.ts')
    const s=window.__store.getState(),room=tourRooms(s.home,s.wallHeight)[0],at=suggestViewpoint(s.home,s.furniture,room),gl=window.__three.get().gl,render=gl.render
    let faces=0
    gl.render=function(scene,camera){if(camera.parent?.type==='CubeCamera'){faces++;for(let i=0;i<8;i++)if(scene.getObjectByName('furniture:model-'+i)?.position.y!==1)throw Error('panorama lost wall height')}return render.call(this,scene,camera)}
    try {const tour=await generatePanoramaTour([{id:'r',name:'Test',levelId:'base',levelName:'本层',position:[at[0],1.6,at[1]]}],new AbortController().signal,()=>{});return {faces,ok:tour.nodes[0].image.startsWith('data:image/jpeg'),unchanged:s.furniture===window.__store.getState().furniture}} finally{gl.render=render}
  })
  assert.deepEqual(capture,{faces:6,ok:true,unchanged:true})
  // Click a diagonal architectural wall, then try a disallowed new host opening.
  const target=await page.evaluate(async fixture=>{
    const {planJsonToHome}=await import('/src/gen/importPlan.ts'),{mountSurfaces,surfacePoint}=await import('/src/gen/wallMount.ts')
    fixture.walls.push({id:'diagonal',levelId:'L2',start:[600,700],end:[900,400],thickness:20,height:2.8,kind:'interior'})
    const home=planJsonToHome(fixture).home,item={id:'tv',modelId:'builtin:tv',roomId:'bed2',label:'TV',position:[0,0],rotationY:0,scale:1,params:{Width:1.1},source:'manual'}
    window.__store.setState({home,furniture:[item],selectedId:'tv',activeRoomId:'bed2'})
    const surface=mountSurfaces(home,'bed2',3).find(s=>s.host.wallId==='diagonal'&&s.side===1),at=surfacePoint(surface,2.1)
    return {at,normal:surface.normal}
  },fixture)
  await pause(700)
  await page.evaluate(({at,normal})=>{const r=window.__three.get();r.controls.target.set(at[0],1.5,at[1]);r.camera.position.set(at[0]+normal[0]*4,1.5,at[1]+normal[1]*4);r.camera.zoom=100;r.camera.updateProjectionMatrix();r.controls.update()},target)
  await pause(150);await click('挂到墙上');const diagonal=await point(target.at[0],1.5,target.at[1]);await page.mouse.move(diagonal.x,diagonal.y);await page.mouse.click(diagonal.x,diagonal.y)
  await page.waitForFunction(()=>window.__store.getState().furniture[0].wallMount?.host.wallId==='diagonal')
  assert.ok(Math.abs((await state())[0].rotationY)>.5)
  await page.screenshot({path:resolve(output,'diagonal-mounted.png')})
  await page.click('[title="换模 Swap model"]');await page.waitForSelector('[data-modal]')
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.model-card')].some(c=>c.textContent.includes('Sofa'))),false)
  await page.keyboard.press('Escape')
  assert.equal(aiWrites,0);assert.deepEqual(errors,[])
  console.log('Wall mount desktop UI: preview/cancel, wall click, height, drag/undo/redo, TV stand, reload, isolated package, invalid import and walkthrough passed')
} finally {await context.close();await browser.close()}
