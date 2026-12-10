import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const output = '.local/walk-ui'
await mkdir(output, { recursive: true })
const browser = await launchBrowser()
const fixture = JSON.parse(await readFile(new URL('./fixtures/plan-precision.json', import.meta.url), 'utf8'))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function click(page, text, root = 'dialog[open]') {
  const handle = await page.evaluateHandle(({ text, root }) => [...document.querySelectorAll(`${root} button`)].find(b => b.textContent.includes(text)), { text, root })
  assert.ok(handle.asElement(), text); await handle.asElement().click(); await handle.dispose()
}
const position = page => page.$eval('.walk-viewer canvas', c => JSON.parse(c.dataset.walkPosition))
const furnitureMaterials = page => page.evaluate(() => ['chair', 'toaster'].map(id => {
  const names = new Set()
  window.__three.get().scene.getObjectByName(`furniture:${id}`).traverse(mesh => {
    if (mesh.isMesh && mesh.castShadow) {
      for (const m of [mesh.material].flat()) names.add([m.type, m.name].filter(Boolean).join('/'))
    }
  })
  return [...names].sort()
}))
async function ready(page) { await page.waitForFunction(() => !!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition && !document.querySelector('.walk-dialog .tour-loading'), { timeout: 60000 }) }
try {
  for (const viewport of [{ width: 1440, height: 1000 }]) {
    const context = await browser.createBrowserContext(), page = await context.newPage()
    await page.setViewport(viewport)
    let aiWrites = 0
    const errors = await preparePage(page, request => {
      if (request.method() !== 'GET') aiWrites++
      return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, codex: { available: true }, busy: false }) })
    })
    try {
      await page.goto(appUrl(), { waitUntil: 'networkidle0' })
      await page.waitForFunction(() => !!window.__three?.get().controls && !!window.__store)
      await page.waitForSelector('.loading-veil', { hidden: true })
      await page.evaluate(narrowDoor => {
        const room = (id, x) => ({ id, name: id, type: 'living', rect: { x, z: 0, w: 6, d: 6 }, partitionHeight: 0, salt: 0 })
        const windows = ['a','b'].flatMap(a => [1,3,5].map(offset => ({
          id: a + offset, a, b: 'exterior', side: 'n', kind: 'window', width: 1, offset,
        })))
        window.__store.setState({ home: { rooms: [room('a', -3), room('b', 3)], openings: [{ id: 'door', a: 'a', b: 'b', side: 'e', kind: 'door', width: narrowDoor ? .3 : 1, offset: narrowDoor ? 3 : 4 }, ...windows] },
          furniture: [
            { id: 'chair', roomId: 'a', modelId: 'builtin:chair', position: [1,1], rotationY: 0, scale: 1, params: {} },
            { id: 'toaster', roomId: 'b', modelId: 'kenney:toaster', position: [2,2], rotationY: 0, scale: 1, params: {} },
          ], activeRoomId: 'a', selectedId: 'chair', planTab: 'home' })
      }, true)
      await pause(800)
      await page.evaluate(async () => { (await import('/src/three/runtime.ts')).requestView('iso-ne') })
      await pause(600)
      const before = await page.evaluate(() => {
        const s=window.__store.getState(),r=window.__three.get(),render=r.gl.render
        window.__editorDraws=0
        r.gl.render=function(...args){window.__editorDraws++;return render.apply(this,args)}
        return {project:s.exportProject(),active:s.activeRoomId,selected:s.selectedId,camera:r.camera.position.toArray(),target:r.controls.target.toArray(),frameloop:r.frameloop}
      })
      await click(page, '自由漫游', '.topbar'); await ready(page)
      assert.deepEqual(await page.evaluate(() => {
        const scene = window.__three.get().scene
        let windows = 0, hasRelief = false
        scene.traverseVisible(o => {
          if (o.userData.daylight) windows++
          if (o.userData.routeSurface === 'floor') hasRelief ||= [o.material].flat().some(m => m.bumpMap && m.bumpMap === m.map)
        })
        return { windows, hasRelief }
      }), { windows: 6, hasRelief: true })
      assert.deepEqual(await furnitureMaterials(page), [
        ['MeshStandardMaterial'], ['MeshStandardMaterial/metal', 'MeshStandardMaterial/metalMedium'],
      ], 'walkthrough uses PBR and keeps both authored GLB finishes')
      await pause(500)
      const idleBefore=await page.evaluate(()=>({walk:Number(document.querySelector('.walk-viewer canvas').dataset.walkFrames),editor:window.__editorDraws,loop:window.__three.get().frameloop}))
      assert.ok(idleBefore.walk>0,'viewer has rendered');assert.equal(idleBefore.loop,'demand')
      await pause(250)
      assert.deepEqual(await page.evaluate(()=>({walk:Number(document.querySelector('.walk-viewer canvas').dataset.walkFrames),editor:window.__editorDraws,loop:window.__three.get().frameloop})),idleBefore,'idle viewer and editor do not keep drawing')
      const start = await position(page)
      assert.deepEqual(start, [-3, 0])
      await page.$eval('.walk-viewer', c => c.scrollIntoView({ block: 'center' }))
      // Project an actual floor location into the live viewport, then use mouse input.
      const point = await page.evaluate(async () => {
        const T = await import('/node_modules/three/build/three.module.js'), c = document.querySelector('.walk-viewer canvas'), b=c.getBoundingClientRect(),p=JSON.parse(c.dataset.walkPosition)
        const camera = new T.PerspectiveCamera(75,b.width/b.height,.03,1000)
        camera.position.set(p[0],1.6,p[1]);camera.lookAt(p[0],1.6+Math.sin(-.18),p[1]-Math.cos(-.18));camera.updateMatrixWorld()
        const target=[p[0]+.2,p[1]-2],v=new T.Vector3(target[0],0,target[1]).project(camera)
        return {x:b.x+(v.x+1)*b.width/2,y:b.y+(1-v.y)*b.height/2,target}
      })
      await page.mouse.click(point.x,point.y)
      await page.waitForFunction(() => document.querySelector('.walk-viewer canvas')?.dataset.walkMoving==='true')
      const midway=await position(page)
      assert.ok(Math.hypot(midway[0]-point.target[0],midway[1]-point.target[1])>.2,'moves progressively, not teleporting')
      await page.waitForFunction(() => document.querySelector('.walk-viewer canvas')?.dataset.walkMoving==='false', {timeout:20000})
      const end=await position(page)
      end.forEach((v,i)=>assert.ok(Math.abs(v-point.target[i])<.05,'floor click reaches requested location'))
      await page.$eval('.walk-viewer', c=>c.scrollIntoView({block:'center'}))
      const box=await (await page.$('.walk-viewer canvas')).boundingBox(),a={x:box.x+box.width/2,y:box.y+box.height/2},b={x:a.x+50,y:a.y+20}
      await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:4});await page.mouse.up()
      await pause(100)
      assert.deepEqual(await position(page),end,'drag does not trigger movement')
      await page.mouse.click(a.x,box.y+25)
      await page.waitForFunction(()=>document.querySelector('.walk-status')?.textContent.includes('请点击可见的地面'))
      assert.deepEqual(await position(page),end,'wall/ceiling click does not move')
      await page.select('[aria-label="漫游目标房间"]','b')
      await click(page,'前往房间')
      await page.waitForFunction(()=>document.querySelector('.walk-viewer canvas')?.dataset.walkMoving==='true')
      await page.evaluate(async()=>{
        const {createWalkMap}=await import('/src/lib/walkthrough.ts'),s=window.__store.getState(),map=createWalkMap(s.home,s.furniture,s.wallHeight,'base')
        window.__walkSamples=[];window.__walkInvalid=[]
        const sample=()=>{const c=document.querySelector('.walk-viewer canvas');if(!c?.dataset.walkPosition)return;const p=JSON.parse(c.dataset.walkPosition),prev=window.__walkSamples.at(-1);if(!map.fits(p)||(prev&&!map.clear(prev,p)))window.__walkInvalid.push(p);window.__walkSamples.push(p);if(c.dataset.walkMoving==='true')requestAnimationFrame(sample)};sample()
      })
      await page.waitForFunction(()=>document.querySelector('.walk-viewer canvas')?.dataset.walkMoving==='false',{timeout:30000})
      const journey=await page.evaluate(()=>({samples:window.__walkSamples,bad:window.__walkInvalid}))
      assert.deepEqual(journey.bad,[])
      const doorZ = 0
      assert.ok(journey.samples.some(([x,z])=>Math.abs(x)<.05&&Math.abs(z-doorZ)<.15),'point camera crosses through actual door')
      const arrived=await position(page);assert.ok(Math.hypot(arrived[0]-3,arrived[1])<.01)
      await page.click('.walk-dialog [aria-label="放大"]');await page.click('.walk-dialog [aria-label="缩小"]')
      await page.$eval('.walk-viewer',c=>c.scrollIntoView({block:'center'}))
      await page.screenshot({path:join(output,`walk-${viewport.width}.png`)})
      const layout=await page.$eval('dialog[open]',d=>({overflow:d.scrollWidth>d.clientWidth,footer:d.querySelector('footer').getBoundingClientRect().bottom<=innerHeight,small:[...d.querySelectorAll('button')].some(b=>b.getBoundingClientRect().height<43.9)}))
      assert.deepEqual(layout,{overflow:false,footer:true,small:false})
      for (const width of [1024,768,390,viewport.width]) {
        await page.setViewport({width,height:width===390?844:viewport.height})
        const fits=await page.$eval('.walk-dialog',d=>{
          const viewer=d.querySelector('canvas').getBoundingClientRect()
          return viewer.width===innerWidth && viewer.height===innerHeight && [...d.querySelectorAll('select,button')].every(el=>{
            const r=el.getBoundingClientRect()
            return r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight
          })
        })
        assert.ok(fits,`immersive canvas and controls fit at ${width}px`)
      }
      await page.select('[aria-label="漫游目标房间"]','a');await click(page,'前往房间');await click(page,'停止移动');await pause(100)
      assert.equal(await page.$eval('.walk-viewer canvas',c=>c.dataset.walkMoving),'false')
      await click(page,'退出漫游');await pause(500)
      assert.deepEqual(await furnitureMaterials(page), [['MeshToonMaterial'], ['MeshToonMaterial']], 'editor restores cartoon furniture')
      const after=await page.evaluate(async()=>{const s=window.__store.getState(),r=window.__three.get(),{usePanoramaCapture}=await import('/src/three/panoramaState.ts');return{project:s.exportProject(),active:s.activeRoomId,selected:s.selectedId,camera:r.camera.position.toArray(),target:r.controls.target.toArray(),frameloop:r.frameloop,capture:usePanoramaCapture.getState().levelId,walking:usePanoramaCapture.getState().walking}})
      assert.equal(after.capture,null);assert.equal(after.walking,false)
      for(const key of ['project','active','selected','camera','target','frameloop'])assert.deepEqual(after[key],before[key],`${key} restored`)
      await click(page,'自由漫游','.topbar');await ready(page);await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true})
      {
        await page.evaluate(async input=>{
          const {planJsonToHome}=await import('/src/gen/importPlan.ts')
          input.levels.push({id:'walk-upper',name:'漫游二层',elevation:6,height:3})
          input.spaces.push({...input.spaces.find(s=>s.id==='bed2'),id:'walk-upper-room',levelId:'walk-upper',name:'上层房间'})
          const {home}=planJsonToHome(input)
          window.__store.getState().importHome(home,undefined,[]);window.__store.setState({activeRoomId:'bed2'})
        },fixture)
        await pause(600);await click(page,'自由漫游','.topbar');await ready(page)
        await page.select('[aria-label="漫游楼层"]','walk-upper');await ready(page)
        await page.waitForFunction(()=>document.querySelector('.walk-status')?.textContent.includes('上层房间'))
        assert.equal(await page.evaluate(async()=>{const{usePanoramaCapture}=await import('/src/three/panoramaState.ts');return usePanoramaCapture.getState().levelId}),'walk-upper',await page.$eval('.walk-status',n=>n.textContent))
        await page.evaluate(async()=>{const{usePanoramaCapture}=await import('/src/three/panoramaState.ts');usePanoramaCapture.setState({error:'simulated walk failure'})})
        await page.waitForFunction(()=>document.querySelector('.walk-dialog [role=alert]')?.textContent.includes('simulated walk failure'))
        await click(page,'重试');await ready(page)
        await click(page,'退出漫游')
        // Closing during model setup must release the shared scene override as well.
        await page.evaluate(async()=>{const{useUI}=await import('/src/ui/uiStore.ts');useUI.getState().openModal({kind:'walk'});requestAnimationFrame(()=>useUI.getState().closeModal())})
        await pause(300)
        assert.equal(await page.evaluate(async()=>{const{usePanoramaCapture}=await import('/src/three/panoramaState.ts');return usePanoramaCapture.getState().levelId}),null)
      }
      assert.equal(aiWrites,0);assert.deepEqual(errors,[])
      console.log(`Walkthrough UI: ${viewport.width}x${viewport.height} click, smooth motion, doors, stop, camera/project restoration passed`)
    } finally {await context.close()}
  }
} finally {await browser.close()}
