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
async function ready(page) { await page.waitForFunction(() => !!document.querySelector('.walk-viewer canvas')?.dataset.walkPosition && !document.querySelector('.walk-dialog .tour-loading'), { timeout: 60000 }) }
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3 }, { width: 844, height: 390, isMobile: true, hasTouch: true, deviceScaleFactor: 3 }, { width: 320, height: 568, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }]) {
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
        window.__store.setState({ home: { rooms: [room('a', -3), room('b', 3)], openings: [{ id: 'door', a: 'a', b: 'b', side: 'e', kind: 'door', width: narrowDoor ? .3 : 1, offset: narrowDoor ? 3 : 4 }] },
          furniture: [{ id: 'chair', roomId: 'a', modelId: 'builtin:chair', position: [1,1], rotationY: 0, scale: 1, params: {} }], activeRoomId: 'a', selectedId: 'chair', planTab: 'home' })
      }, !viewport.hasTouch)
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
      await pause(500)
      const idleBefore=await page.evaluate(()=>({walk:Number(document.querySelector('.walk-viewer canvas').dataset.walkFrames),editor:window.__editorDraws,loop:window.__three.get().frameloop}))
      assert.ok(idleBefore.walk>0,'viewer has rendered');assert.equal(idleBefore.loop,'demand')
      await pause(250)
      assert.deepEqual(await page.evaluate(()=>({walk:Number(document.querySelector('.walk-viewer canvas').dataset.walkFrames),editor:window.__editorDraws,loop:window.__three.get().frameloop})),idleBefore,'idle viewer and editor do not keep drawing')
      if(viewport.hasTouch){
        const mobile=await page.$eval('.walk-dialog',d=>{const c=d.querySelector('canvas'),b=d.querySelector('.plan-dialog-body'),v=c.getBoundingClientRect(),f=d.querySelector('footer').getBoundingClientRect();return {overflow:b.scrollHeight>b.clientHeight+1,viewer:v.height,allVisible:v.top>=0&&v.bottom<=f.top,ratio:c.width/v.width,font:parseFloat(getComputedStyle(d.querySelector('select')).fontSize)}})
        assert.equal(mobile.overflow,false);assert.ok(mobile.viewer>180);assert.equal(mobile.allVisible,true);assert.ok(mobile.ratio<=1.51);assert.ok(mobile.font>=16)
        assert.equal(await page.$eval('.walk-dialog',d=>[...d.querySelectorAll('button')].some(b=>b.scrollWidth>b.clientWidth)),false,'mobile button labels fit')
      }
      const start = await position(page)
      assert.deepEqual(start, [-3, 0])
      await page.$eval('.walk-viewer', c => c.scrollIntoView({ block: 'center' }))
      // Project an actual floor location into the live viewport, then use mouse/touch input.
      const point = await page.evaluate(async () => {
        const T = await import('/node_modules/three/build/three.module.js'), c = document.querySelector('.walk-viewer canvas'), b=c.getBoundingClientRect(),p=JSON.parse(c.dataset.walkPosition)
        const camera = new T.PerspectiveCamera(75,b.width/b.height,.03,1000)
        camera.position.set(p[0],1.6,p[1]);camera.lookAt(p[0],1.6+Math.sin(-.18),p[1]-Math.cos(-.18));camera.updateMatrixWorld()
        const target=[p[0]+.2,p[1]-2],v=new T.Vector3(target[0],0,target[1]).project(camera)
        return {x:b.x+(v.x+1)*b.width/2,y:b.y+(1-v.y)*b.height/2,target}
      })
      if(viewport.hasTouch) await page.touchscreen.tap(point.x,point.y)
      else await page.mouse.click(point.x,point.y)
      await page.waitForFunction(() => document.querySelector('.walk-viewer canvas')?.dataset.walkMoving==='true')
      const midway=await position(page)
      assert.ok(Math.hypot(midway[0]-point.target[0],midway[1]-point.target[1])>.2,'moves progressively, not teleporting')
      await page.waitForFunction(() => document.querySelector('.walk-viewer canvas')?.dataset.walkMoving==='false', {timeout:20000})
      const end=await position(page)
      end.forEach((v,i)=>assert.ok(Math.abs(v-point.target[i])<.05,'floor click reaches requested location'))
      await page.$eval('.walk-viewer', c=>c.scrollIntoView({block:'center'}))
      const box=await (await page.$('.walk-viewer canvas')).boundingBox(),a={x:box.x+box.width/2,y:box.y+box.height/2},b={x:a.x+50,y:a.y+20}
      if(viewport.hasTouch){const cd=await page.createCDPSession();await cd.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[a]});await cd.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[b]});await cd.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cd.detach()}
      else {await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:4});await page.mouse.up()}
      await pause(100)
      assert.deepEqual(await position(page),end,'drag does not trigger movement')
      if(viewport.hasTouch) await page.touchscreen.tap(a.x,box.y+25)
      else await page.mouse.click(a.x,box.y+25)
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
      const doorZ = viewport.hasTouch ? 1 : 0
      assert.ok(journey.samples.some(([x,z])=>Math.abs(x)<.05&&Math.abs(z-doorZ)<(viewport.hasTouch ? .5 : .15)),'point camera crosses through actual door')
      const arrived=await position(page);assert.ok(Math.hypot(arrived[0]-3,arrived[1])<.01)
      if(viewport.hasTouch){
        const c=await page.$('.walk-viewer canvas'),box=await c.boundingBox(),cy=box.y+box.height/2,cx=box.x+box.width/2,cd=await page.createCDPSession()
        const fov=await c.evaluate(c=>Number(c.dataset.walkFov))
        const fingers=distance=>[{x:cx-distance,y:cy,id:1},{x:cx+distance,y:cy,id:2}]
        await cd.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:fingers(25)})
        await cd.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:fingers(45)})
        await cd.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
        await page.waitForFunction(before=>Number(document.querySelector('.walk-viewer canvas').dataset.walkFov)<before,{},fov)
        assert.deepEqual(await position(page),arrived,'pinch does not move the viewpoint')
        assert.equal(await c.evaluate(c=>c.dataset.walkMoving),'false')
        // Cancelled touch must never leave a pending click or stuck drag.
        await cd.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:cx,y:cy,id:1}]})
        await cd.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]})
        assert.deepEqual(await position(page),arrived)
        const insets=viewport.width<viewport.height?{top:28,bottom:24,left:0,right:0}:{top:0,bottom:20,left:30,right:30}
        await cd.send('Emulation.setSafeAreaInsetsOverride',{insets});await pause(150)
        const safe=await page.$eval('.walk-dialog',d=>{const h=d.querySelector('header').getBoundingClientRect(),f=d.querySelector('footer').getBoundingClientRect(),v=d.querySelector('canvas').getBoundingClientRect();return{top:h.top,left:v.left,right:v.right,bottom:f.bottom,overflow:d.querySelector('.plan-dialog-body').scrollHeight>d.querySelector('.plan-dialog-body').clientHeight+1}})
        assert.ok(safe.top>=insets.top);assert.ok(safe.left>=insets.left&&safe.right<=viewport.width-insets.right);assert.ok(safe.bottom<=viewport.height-insets.bottom);assert.equal(safe.overflow,false)
        await page.screenshot({path:join(output,`mobile-safe-${viewport.width}.png`)})
        await cd.send('Emulation.setSafeAreaInsetsOverride',{insets:{}});await cd.detach()
        if(viewport.width<viewport.height){
          await page.setViewport({...viewport,width:844,height:390});await pause(200)
          assert.deepEqual(await position(page),arrived,'rotation preserves viewpoint')
          assert.equal(await page.$eval('.walk-dialog .plan-dialog-body',n=>n.scrollHeight>n.clientHeight+1),false)
          await page.setViewport(viewport);await pause(200)
          assert.deepEqual(await position(page),arrived)
        }
      }
      await click(page,'放大 +');await click(page,'缩小 −')
      await page.$eval('.walk-viewer',c=>c.scrollIntoView({block:'center'}))
      await page.screenshot({path:join(output,`walk-${viewport.width}.png`)})
      const layout=await page.$eval('dialog[open]',d=>({overflow:d.scrollWidth>d.clientWidth,footer:d.querySelector('footer').getBoundingClientRect().bottom<=innerHeight,small:[...d.querySelectorAll('button')].some(b=>b.getBoundingClientRect().height<43.9)}))
      assert.deepEqual(layout,{overflow:false,footer:true,small:false})
      await page.select('[aria-label="漫游目标房间"]','a');await click(page,'前往房间');await click(page,'停止移动');await pause(100)
      assert.equal(await page.$eval('.walk-viewer canvas',c=>c.dataset.walkMoving),'false')
      await click(page,'退出漫游');await pause(500)
      const after=await page.evaluate(async()=>{const s=window.__store.getState(),r=window.__three.get(),{usePanoramaCapture}=await import('/src/three/panoramaState.ts');return{project:s.exportProject(),active:s.activeRoomId,selected:s.selectedId,camera:r.camera.position.toArray(),target:r.controls.target.toArray(),frameloop:r.frameloop,capture:usePanoramaCapture.getState().levelId,walking:usePanoramaCapture.getState().walking}})
      assert.equal(after.capture,null);assert.equal(after.walking,false)
      for(const key of ['project','active','selected','camera','target','frameloop'])assert.deepEqual(after[key],before[key],`${key} restored`)
      await click(page,'自由漫游','.topbar');await ready(page);await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true})
      if(!viewport.hasTouch){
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
      console.log(`Walkthrough UI: ${viewport.width}x${viewport.height} click, smooth motion, doors, touch, stop, camera/project restoration passed`)
    } finally {await context.close()}
  }
} finally {await browser.close()}
