import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

await mkdir('.local/room-finishes', { recursive: true })
const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = await preparePage(page)
  await page.evaluateOnNewDocument(() => {
    if (!localStorage.getItem('openhome3d')) localStorage.setItem('openhome3d', JSON.stringify({ version: 2, state: {
      home: { rooms: ['a','b'].map((id,i) => ({ id, name:i?'卧室':'客厅', type:'living',rect:{x:i?2:-2,z:0,w:4,d:4},salt:0,partitionHeight:0 })),
        openings:[{id:'door',kind:'open',a:'a',b:'b',side:'e',offset:2,width:1}] }, furniture: [],
    } }))
  })
  await page.goto(appUrl(), { waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden:true })
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width=80;c.height=40
    const ctx = c.getContext('2d');ctx.fillStyle='#ff8844';ctx.fillRect(0,0,80,40);ctx.fillStyle='#3344bb';ctx.fillRect(0,0,40,20)
    return c.toDataURL('image/png').split(',')[1]
  })
  const file=resolve('.local/room-finishes/checker.png');await writeFile(file,Buffer.from(png,'base64'))
  const paint = async (surface, color) => page.$eval(`input[aria-label="${surface==='wall'?'墙体':'地板'}颜色 ${surface==='wall'?'Wall':'Floor'} color"]`, (input,color) => {
    input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,color)
    input.dispatchEvent(new Event('input',{bubbles:true}));input.blur()
  }, color)
  const select = id => page.select('[aria-label="装修应用范围"]',id)
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const sample = async (origin, direction) => {
    await settle()
    return page.evaluate(async ({origin,direction}) => {
      const { Raycaster,Vector3 }=await import('/node_modules/three/build/three.module.js')
      const group=window.__three.get().scene, meshes=[];group.updateWorldMatrix(true,true)
      group.traverse(o=>{if(o.type==='Mesh')meshes.push(o)})
      const hit=new Raycaster(new Vector3(...origin),new Vector3(...direction)).intersectObjects(meshes,false)[0]
      if(!hit)return null
      const material=Array.isArray(hit.object.material)?hit.object.material[hit.face.materialIndex]:hit.object.material
      return {type:material.type,bump:!!material.bumpMap,color:material.color.getHexString(),map:!!material.map,repeat:material.map?.repeat.toArray(),point:hit.point.toArray()}
    },{origin,direction})
  }
  await page.click('button[title="显示 Display"]')
  const material = value => page.select('[aria-label="墙面材质"]', value)
  await material('tile')
  assert.equal((await sample([1,1,-1],[-1,0,0])).type,'MeshPhongMaterial')
  await select('a'); await material('brick')
  assert.equal((await sample([-1,1,-1],[1,0,0])).bump,true)
  await material('paint')
  assert.equal((await sample([-1,1,-1],[1,0,0])).type,'MeshLambertMaterial')
  await material('')
  assert.equal((await sample([-1,1,-1],[1,0,0])).type,'MeshPhongMaterial')
  await material('brick')
  await select('a');await paint('wall','#cc4433');await paint('floor','#33aa55')
  await select('b');await paint('wall','#3366cc');await paint('floor','#ddbb44')
  assert.equal((await sample([-1,1,-1],[1,0,0])).color,'cc4433','shared wall A side')
  assert.equal((await sample([1,1,-1],[-1,0,0])).color,'3366cc','shared wall B side')
  assert.equal((await sample([-2,1,0],[0,-1,0])).color,'33aa55')
  assert.equal((await sample([2,1,0],[0,-1,0])).color,'ddbb44')
  const hole=await sample([-1,1,0],[1,0,0]);assert.ok(hole.point[0]>.1,'door remains open')
  await select('a')
  await (await page.$('[data-surface=wall] input[type=file]')).uploadFile(file)
  await page.waitForFunction(()=>!!window.__store.getState().roomFinishes.a.wallTexture)
  await page.waitForFunction(()=>document.querySelector('[data-surface=wall] img')?.complete)
  await settle()
  assert.equal((await sample([-1,1,-1],[1,0,0])).map,true)
  assert.equal((await sample([1,1,-1],[-1,0,0])).map,false)
  await page.$eval('input[aria-label="纹理宽度（米）"]',input=>{input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur()})
  await settle(); assert.deepEqual((await sample([-1,1,-1],[1,0,0])).repeat,[.5,1])
  await (await page.$('[data-surface=floor] input[type=file]')).uploadFile(file)
  await page.waitForFunction(()=>!!window.__store.getState().roomFinishes.a.floorTexture)
  await settle();assert.equal((await sample([-2,1,0],[0,-1,0])).map,true)
  await (await page.$('[data-surface=ceiling] input[type=file]')).uploadFile(file)
  await page.waitForFunction(()=>!!window.__store.getState().roomFinishes.a.ceilingTexture)
  await page.$eval('input[aria-label="天花板纹理宽度（米）"]',input=>{input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur()})
  await select('')
  await (await page.$('[data-surface=ceiling] input[type=file]')).uploadFile(file)
  await page.waitForFunction(()=>!!window.__store.getState().ceilingTexture)
  await page.keyboard.press('Escape')
  await page.screenshot({path:'.local/room-finishes/ordinary.png'})
  const snapshot=await page.evaluate(()=>structuredClone(window.__store.getState().roomFinishes))
  const packed=await page.evaluate(async()=>await (await import('/src/lib/projectPackage.ts')).exportCompleteProject())
  assert.ok(JSON.parse(packed).roomFinishes.a.wallTexture.image.startsWith('data:image/jpeg;'))
  assert.equal(JSON.parse(packed).scene.wallMaterial,'tile')
  assert.equal(JSON.parse(packed).roomFinishes.a.wallMaterial,'brick')
  assert.equal(JSON.parse(packed).roomFinishes.a.ceilingTexture.widthM,2)
  assert.ok(JSON.parse(packed).ceilingTexture.image.startsWith('data:image/jpeg;'))
  const badCeiling=JSON.parse(packed);badCeiling.ceilingTexture.image='bad'
  assert.equal(await page.evaluate(async json=>{
    const before=window.__store.getState().ceilingTexture
    try{await (await import('/src/lib/projectPackage.ts')).importCompleteProject(json);return false}catch{return before===window.__store.getState().ceilingTexture}
  },JSON.stringify(badCeiling)),true,'invalid ceiling cannot replace current project')
  const invalid=JSON.parse(packed);invalid.roomFinishes.a.wallTexture.image='bad'
  const rejection=await page.evaluate(async json=>{
    const before=JSON.stringify(window.__store.getState().roomFinishes)
    try{await (await import('/src/lib/projectPackage.ts')).importCompleteProject(json);return false}catch{return before===JSON.stringify(window.__store.getState().roomFinishes)}
  },JSON.stringify(invalid));assert.equal(rejection,true)
  await page.evaluate(async json=>await (await import('/src/lib/projectPackage.ts')).importCompleteProject(json),packed)
  await settle();assert.equal((await sample([-1,1,-1],[1,0,0])).map,true)
  assert.equal((await sample([1,1,-1],[-1,0,0])).color,'3366cc')
  await page.reload({waitUntil:'networkidle0'});await page.waitForSelector('.loading-veil',{hidden:true})
  assert.equal((await sample([-2,1,0],[0,-1,0])).map,true)
  assert.equal((await sample([-1,1,-1],[1,0,0])).bump,true)
  assert.equal((await sample([1,1,-1],[-1,0,0])).type,'MeshPhongMaterial')
  assert.equal(await page.evaluate(()=>window.__store.getState().roomFinishes.a.ceilingTexture.widthM),2)
  await page.click('button[title="显示 Display"]');await select('')
  await (await page.$('[data-surface=wall] input[type=file]')).uploadFile(file)
  await page.waitForFunction(()=>!!window.__store.getState().wallTexture)
  await select('b');await settle();assert.equal((await sample([1,1,-1],[-1,0,0])).map,true,'room inherits global texture')
  await page.$eval('[data-surface=wall]',n=>[...n.querySelectorAll('button')].find(b=>b.textContent.includes('移除')).click())
  assert.equal((await sample([1,1,-1],[-1,0,0])).map,false,'explicit no texture overrides global')
  await page.click('[data-inherit=wall]');assert.equal((await sample([1,1,-1],[-1,0,0])).map,true)
  // Pause decoding to switch scope while an upload is in flight.
  await select('a')
  await page.evaluate(()=>{const original=HTMLImageElement.prototype.decode;window.releaseDecode=null;HTMLImageElement.prototype.decode=function(){HTMLImageElement.prototype.decode=original;return new Promise(resolve=>{window.releaseDecode=()=>resolve(original.call(this))})}})
  const aBefore=await page.evaluate(()=>JSON.stringify(window.__store.getState().roomFinishes.a))
  await (await page.$('[data-surface=wall] input[type=file]')).uploadFile(file)
  await page.waitForFunction(()=>!!window.releaseDecode);await select('b');await page.evaluate(()=>window.releaseDecode())
  await settle();assert.equal(await page.evaluate(()=>JSON.stringify(window.__store.getState().roomFinishes.a)),aBefore,'late upload cannot change previous room')
  await page.keyboard.press('Escape')
  await page.evaluate(async()=>{
    const {useUI}=await import('/src/ui/uiStore.ts');useUI.getState().openModal({kind:'walk'})
  })
  await page.waitForFunction(()=>!!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition,{timeout:60000})
  assert.deepEqual((await sample([-2,1.6,0],[0,1,0])).repeat,[.5,1],'room ceiling uses independent width')
  assert.deepEqual((await sample([2,1.6,0],[0,1,0])).repeat,[1,2],'other room inherits ceiling')
  await page.evaluate(()=>window.__store.getState().setRoomFinish('b',{ceilingTexture:null}))
  assert.equal((await sample([2,1.6,0],[0,1,0])).map,false)
  await page.evaluate(()=>window.__store.getState().undo())
  assert.equal((await sample([2,1.6,0],[0,1,0])).map,true)
  const ceilingUV=await page.evaluate(()=>{
    const g=window.__three.get().scene.getObjectByName('panorama-ceilings').geometry
    return [...Array(g.attributes.position.count).keys()].every(i=>g.attributes.uv.getX(i)===g.attributes.position.getX(i)&&g.attributes.uv.getY(i)===g.attributes.position.getZ(i))
  });assert.equal(ceilingUV,true,'ceiling UVs stay in world meters')
  await page.focus('.walk-viewer canvas')
  for(let i=0;i<9;i++) await page.keyboard.press('ArrowUp')
  await settle()
  await page.screenshot({path:'.local/room-finishes/walk.png'})
  await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true})
  const tour=await page.evaluate(async()=>{
    const {captureTour}=await import('/src/three/panoramaCapture.ts')
    const result=await captureTour(window.__three,[{id:'a',name:'客厅',levelId:'base',levelName:'本层',position:[-2,1.6,0]}],new AbortController().signal,()=>{})
    return result.nodes[0].image.startsWith('data:image/jpeg;')
  });assert.equal(tour,true)
  const layout=await page.evaluate(()=>window.__store.getState().exportProject())
  assert.equal(JSON.parse(layout).roomFinishes.a.wallTexture,undefined)
  assert.equal(JSON.parse(layout).roomFinishes.a.ceilingTexture,undefined)
  await page.evaluate(json=>window.__store.getState().importProject(json),layout)
  assert.equal((await sample([-1,1,-1],[1,0,0])).map,false)
  assert.equal((await sample([-1,1,-1],[1,0,0])).color,snapshot.a.wallColor.slice(1))
  assert.equal(await page.evaluate(()=>window.__store.getState().ceilingTexture),null)
  const legacy=JSON.parse(packed);delete legacy.ceilingTexture;delete legacy.roomFinishes.a.ceilingTexture
  await page.evaluate(async json=>await (await import('/src/lib/projectPackage.ts')).importCompleteProject(json),JSON.stringify(legacy))
  assert.equal(await page.evaluate(()=>window.__store.getState().ceilingTexture),null,'old package has no ceiling texture')
  assert.equal(await page.evaluate(()=>window.__store.getState().roomFinishes.a.wallColor),snapshot.a.wallColor)
  await page.evaluate(async texture=>{
    const {architectureToHome}=await import('/src/gen/importArchitecture.ts')
    const rotate=([x,z])=>[(x-z)/Math.sqrt(2),(x+z)/Math.sqrt(2)]
    const polygon=(x0,z0,x1,z1)=>[[x0,z0],[x1,z0],[x1,z1],[x0,z1]].map(rotate)
    const plan={version:1,levels:['L','U'].map((id,i)=>({id,name:i?'二楼':'一楼',elevation:i*3,height:3,floorRepair:true})),spaces:[],walls:[],openings:[],furniture:[],dimensions:[],warnings:[],source:{width:600,height:600,bounds:[0,0,600,600],scale:.02,confidence:1}}
    for(const levelId of ['L','U']){
      plan.spaces.push(...[{id:`${levelId}a`,name:'客厅',polygon:polygon(-2,-2,2,-.22),kind:'room',type:'living'},
        {id:`${levelId}b`,name:'卧室',polygon:polygon(-2,.22,2,2),kind:'room',type:'bedroom'},
        {id:`${levelId}void`,name:'挑空',polygon:polygon(-1.5,-1.5,-1,-1),kind:'void',type:'other'}].map(s=>({...s,levelId})))
      const corners=[[-2,-2],[2,-2],[2,2],[-2,2]]
      plan.walls.push({id:`${levelId}shared`,levelId,start:rotate([-2,0]),end:rotate([2,0]),thickness:.2,height:3,kind:'interior'},
        ...corners.map((p,i)=>({id:`${levelId}outer${i}`,levelId,start:rotate(p),end:rotate(corners[(i+1)%4]),thickness:.2,height:3,kind:'exterior'})))
      plan.openings.push({id:`${levelId}door`,wallId:`${levelId}shared`,kind:'open',operation:'open',offset:2,width:.9,height:2.1,sill:0,hinge:'start',swing:1},
        {id:`${levelId}window`,wallId:`${levelId}outer0`,kind:'window',operation:'fixed',offset:2,width:1,height:1.1,sill:.7,hinge:'start',swing:1})
    }
    const s=window.__store.getState();s.importHome(architectureToHome(plan),undefined,[])
    s.setRoomFinish('La',{wallColor:'#cc4433',floorColor:'#33aa55',floorTexture:texture,ceilingTexture:texture})
    s.setRoomFinish('Lb',{wallColor:'#3366cc',floorColor:'#ddbb44'})
    s.setRoomFinish('Ua',{wallColor:'#aa33aa',floorColor:'#33bbbb'})
    s.selectRoom('La')
  },snapshot.a.floorTexture)
  await page.waitForFunction(()=>!!window.__three.get().scene.getObjectByName('architecture:L'))
  const rotate3=([x,y,z])=>[(x-z)/Math.sqrt(2),y,(x+z)/Math.sqrt(2)]
  assert.equal((await sample(rotate3([1,1,-1]),rotate3([0,0,1]))).color,'cc4433','diagonal wall side a')
  assert.equal((await sample(rotate3([1,1,1]),rotate3([0,0,-1]))).color,'3366cc','diagonal wall side b')
  assert.equal((await sample(rotate3([1,.5,-1]),[0,-1,0])).map,true)
  assert.equal((await sample(rotate3([1,.5,1]),[0,-1,0])).color,'ddbb44')
  assert.equal((await sample(rotate3([1,.5,.16]),[0,-1,0])).map,false,'repair strip retains default floor')
  assert.equal(await sample(rotate3([-1.25,.5,-1.25]),[0,-1,0]),null,'real void remains empty')
  await page.click('button[title="顶视图 Top view"]')
  await new Promise(resolve=>setTimeout(resolve,500))
  await page.screenshot({path:'.local/room-finishes/diagonal.png'})
  await page.click('button[title="显示 Display"]');await select('Ua')
  await page.waitForFunction(()=>!!window.__three.get().scene.getObjectByName('architecture:U'))
  assert.equal((await sample(rotate3([1,1,-1]),rotate3([0,0,1]))).color,'aa33aa','same coordinates on another floor have independent finishes')
  await page.keyboard.press('Escape')
  await page.evaluate(async()=>{
    window.__store.getState().selectRoom('La')
    const {useUI}=await import('/src/ui/uiStore.ts');useUI.getState().openModal({kind:'walk'})
  })
  await page.waitForFunction(()=>!!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition,{timeout:60000})
  assert.equal((await sample(rotate3([1,1.6,-1]),[0,1,0])).map,true,'diagonal room ceiling')
  assert.equal((await sample(rotate3([1,1.6,1]),[0,1,0])).map,false,'other room has plain ceiling')
  assert.equal(await sample(rotate3([-1.25,1.6,-1.25]),[0,1,0]),null,'ceiling preserves void')
  await page.select('[aria-label="漫游楼层"]','U')
  await page.waitForFunction(()=>!!window.__three.get().scene.getObjectByName('panorama-level:U'))
  assert.equal((await sample(rotate3([1,1.6,-1]),[0,1,0])).map,false,'upstairs does not inherit downstairs ceiling')
  await page.keyboard.press('Escape')
  assert.deepEqual(errors,[])
  console.log('Room finishes UI: walls/floors/ceilings, diagonal rooms/voids/repair strips, multiple floors, uploads, tiling, inheritance, scope race, save/reload, old package/invalid image, walkthrough and panorama passed')
} finally {await browser.close()}
