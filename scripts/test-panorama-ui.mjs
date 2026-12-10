import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const output = '.local/panorama-ui'
await mkdir(output, { recursive: true })
const fixture = JSON.parse(await readFile(new URL('./fixtures/plan-precision.json', import.meta.url), 'utf8'))
const browser = await launchBrowser()
async function click(page, text, root = 'dialog[open]') {
  const handle = await page.evaluateHandle(({ text, root }) => [...document.querySelectorAll(`${root} button`)].find(b => b.textContent.includes(text)), { text, root })
  assert.ok(handle.asElement(), text); await handle.asElement().click(); await handle.dispose()
}
async function ready(page) { await page.waitForFunction(() => document.querySelector('.tour-viewer canvas') && !document.querySelector('.tour-loading'), { timeout: 60000 }) }
try {
  for (const viewport of [{ width: 1440, height: 1000 }]) {
    const context = await browser.createBrowserContext(), page = await context.newPage()
    await page.setViewport(viewport)
    let aiWrites = 0, mockPanorama = ''
    const renderRequests = []
    const errors = await preparePage(page, (request, path) => {
      if (request.method() !== 'GET') aiWrites++
      if (path === '/api/ai/render') {
        const body = JSON.parse(request.postData())
        renderRequests.push(body)
        const result = mockPanorama ? { ok: true, image: mockPanorama, aspect: body.aspect, model: 'mock', durationMs: 5 } :
          { ok: false, code: 'error', error: 'mock panorama render failed' }
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(result) })
      }
      return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, codex: { available: true }, busy: false }) })
    })
    try {
      await page.goto(appUrl(), { waitUntil: 'networkidle0' })
      await page.waitForFunction(() => !!window.__three?.get().controls && !!window.__store)
      await page.waitForSelector('.loading-veil', { hidden: true })
      {
        const restored = await page.evaluate(async () => {
          const { requestView, generatePanoramaTour } = await import('/src/three/runtime.ts')
          const pause = () => new Promise(resolve => setTimeout(resolve, 700))
          const home = { rooms: [{ id: 'simple', name: '普通房间', type: 'living', rect: { x: 0, z: 0, w: 6, d: 6 }, partitionHeight: 0 }], openings: [] }
          window.__store.setState({ home, furniture: [], activeRoomId: 'simple', planTab: 'home' })
          await pause(); requestView('iso-ne'); await pause()
          const root = window.__three.get(), before = root.camera.position.toArray()
          await generatePanoramaTour([{ id: 'simple', name: '普通房间', levelId: 'base', levelName: '本层', position: [0, 1.6, 0] }], new AbortController().signal, () => {})
          await pause()
          return { before, after: root.camera.position.toArray() }
        })
        restored.before.forEach((v, i) => assert.ok(Math.abs(v - restored.after[i]) < .001, 'ordinary home camera restored'))
      }
      await page.evaluate(fixture => { window.__fixture = fixture }, fixture)
      const setup = await page.evaluate(async () => {
        const { planJsonToHome } = await import('/src/gen/importPlan.ts')
        const { defaultParams, getModel, allModels } = await import('/src/models/registry.ts')
        const { set } = await import('/node_modules/idb-keyval/dist/index.js')
        const input = structuredClone(window.__fixture)
        input.levels.push({ id: 'upper-tour', name: '全景二层', elevation: 6, height: 3 })
        input.spaces.push({ ...input.spaces.find(s => s.id === 'bed2'), id: 'upper-room', levelId: 'upper-tour', name: '全景上层房间' })
        const { home } = planJsonToHome(input)
        window.__store.getState().importHome(home, undefined, [])
        const model = allModels().find(m => m.kind === 'glb' && m.type === 'SEATING')
        await set('model:upload:tour-chair', await (await fetch(model.file)).blob())
        window.__store.getState().addUpload({ ...model, id: 'upload:tour-chair', kind: 'upload', brand: 'MY UPLOADS', name: 'Tour uploaded chair', file: undefined })
        const room = home.rooms.find(r => r.id === 'bed2')
        window.__store.setState({ furniture: [
          { id: 'tour-chair', roomId: room.id, modelId: 'upload:tour-chair', label: 'Uploaded chair', position: [-.6,0], rotationY: 0, scale: .7, params: {} },
          { id: 'tour-bed', roomId: room.id, modelId: 'builtin:bed', label: 'Bed', position: [.5,.5], rotationY: 0, scale: .4, params: defaultParams(getModel('builtin:bed')) },
        ], selectedId: 'tour-bed', activeRoomId: room.id, cutawayWalls: true })
        return { home, furniture: window.__store.getState().furniture }
      })
      await page.waitForFunction(() => {
        let meshes = 0; window.__three.get().scene.getObjectByName('furniture:tour-chair')?.traverse(o => { if (o.isMesh) meshes++ }); return meshes > 0
      })
      // Capture a direction-coloured cube using the actual GPU conversion.
      {
        const directions = await page.evaluate(async () => {
          const THREE = await import('/node_modules/three/build/three.module.js')
          const { renderPanorama } = await import('/src/three/panoramaCapture.ts')
          const { gl } = window.__three.get(), scene = new THREE.Scene()
          const positions = [[5,0,0],[-5,0,0],[0,5,0],[0,-5,0],[0,0,5],[0,0,-5]]
          const colors = [0xff0000,0x00ff00,0x0000ff,0xffff00,0xff00ff,0x00ffff]
          positions.forEach((p, i) => { const mesh = new THREE.Mesh(new THREE.PlaneGeometry(10,10), new THREE.MeshBasicMaterial({ color: colors[i] })); mesh.position.fromArray(p); mesh.lookAt(0,0,0); scene.add(mesh) })
          const tone = gl.toneMapping; gl.toneMapping = THREE.NoToneMapping
          let image
          try { image = renderPanorama(gl, scene, [0,0,0]) } finally { gl.toneMapping = tone; scene.children.forEach(m => { m.geometry.dispose(); m.material.dispose() }) }
          window.__directionImage = image
          const bitmap = await createImageBitmap(await (await fetch(image)).blob()), canvas = document.createElement('canvas')
          canvas.width=2048; canvas.height=1024; const ctx=canvas.getContext('2d'); ctx.drawImage(bitmap,0,0); bitmap.close()
          return [[1024,512],[1536,512],[512,512],[1,512],[2046,512],[1024,1],[1024,1022]].map(([x,y])=>[...ctx.getImageData(x,y,1,1).data].slice(0,3))
        })
        const expected = [[0,255,255],[255,0,0],[0,255,0],[255,0,255],[255,0,255],[0,0,255],[255,255,0]]
        directions.forEach((rgb,i) => rgb.forEach((v,j)=>assert.ok(Math.abs(v-expected[i][j])<15, `direction ${i}: ${rgb}`)))
      }
      await click(page, '全景漫游', '.topbar')
      await page.waitForSelector('dialog.tour-dialog[open]')
      await page.select('[aria-label="观看点房间"]','bed2')
      await page.$eval('.tour-map', n => n.scrollIntoView({ block:'center' }))
      const pointDrag=await page.evaluate(async()=>{
        const {tourRooms,viewpointFits}=await import('/src/lib/panorama.ts'),s=window.__store.getState()
        const r=tourRooms(s.home,s.wallHeight).find(r=>r.room.id==='bed2'),circle=document.querySelector('[data-tour-point="bed2"] circle'),map=document.querySelector('.tour-map')
        const before=[Number(circle.getAttribute('cx')),Number(circle.getAttribute('cy'))]
        const next=[[.3,0],[-.3,0],[0,.3],[0,-.3]].map(([x,z])=>[before[0]+x,before[1]+z]).find(p=>viewpointFits(s.home,s.furniture,r,p))
        if(!next)throw Error('test requires another valid standing point')
        const a=new DOMPoint(...before).matrixTransform(map.getScreenCTM()),b=new DOMPoint(...next).matrixTransform(map.getScreenCTM())
        return{before,next,start:{x:a.x,y:a.y},end:{x:b.x,y:b.y}}
      })
      await page.mouse.move(pointDrag.start.x, pointDrag.start.y); await page.mouse.down(); await page.mouse.move(pointDrag.end.x, pointDrag.end.y); await page.mouse.up()
      const actualPoint=await page.$eval('[data-tour-point="bed2"] circle',c=>[Number(c.getAttribute('cx')),Number(c.getAttribute('cy'))])
      actualPoint.forEach((v,i)=>assert.ok(Math.abs(v-pointDrag.next[i])<.08,'viewpoint drag uses SVG metres'))
      await page.screenshot({ path:join(output,`setup-${viewport.width}.png`) })
      await page.evaluate(() => {
        const root=window.__three.get(); window.__beforeTour={project:window.__store.getState().exportProject(),active:window.__store.getState().activeRoomId,selected:window.__store.getState().selectedId,camera:root.camera.position.toArray(),quaternion:root.camera.quaternion.toArray(),target:root.controls.target.toArray()}
      })
      // Keep one room on each level, including the uploaded model on the lower level.
      await page.$$eval('.tour-room-list input', inputs => inputs.forEach(c => { if (!['bed2','upper-room'].includes(c.value) && c.checked) c.click() }))
      await click(page, '生成全景')
      await ready(page)
      const generated = await page.evaluate(async () => {
        const {usePanoramaTour}=await import('/src/state/panoramaTour.ts')
        const {usePanoramaCapture}=await import('/src/three/panoramaState.ts')
        const t=usePanoramaTour.getState().tour, root=window.__three.get(), s=window.__store.getState()
        return {count:t.nodes.length,levels:t.nodes.map(n=>n.levelId),images:t.nodes.map(n=>n.image.startsWith('data:image/jpeg;base64,')),capture:usePanoramaCapture.getState().levelId,
          before:window.__beforeTour,after:{project:s.exportProject(),active:s.activeRoomId,selected:s.selectedId,camera:root.camera.position.toArray(),quaternion:root.camera.quaternion.toArray(),target:root.controls.target.toArray()}}
      })
      assert.equal(generated.count,2,JSON.stringify(generated.levels)); assert.equal(new Set(generated.levels).size,2)
      assert.ok(generated.images.every(Boolean)); assert.equal(generated.capture,null)
      assert.equal(generated.before.project,generated.after.project); assert.equal(generated.before.selected,generated.after.selected); assert.equal(generated.before.active,generated.after.active)
      generated.before.camera.forEach((v,i)=>assert.ok(Math.abs(v-generated.after.camera[i])<.001,'camera restored'))
      generated.before.quaternion.forEach((v,i)=>assert.ok(Math.abs(v-generated.after.quaternion[i])<.001,'camera rotation restored'))
      generated.before.target.forEach((v,i)=>assert.ok(Math.abs(v-generated.after.target[i])<.001,'orbit target restored'))
      await click(page,'编辑热点')
      await page.$eval('.tour-viewer',n=>n.scrollIntoView({block:'center'}))
      const canvas=await page.$('.tour-viewer canvas'), box=await canvas.boundingBox()
      await page.mouse.click(box.x+box.width/2,box.y+box.height/2)
      const target=await page.$eval('[aria-label="热点目标房间"]',n=>n.options[1].value)
      await page.select('[aria-label="热点目标房间"]',target); await click(page,'添加热点')
      await page.waitForSelector('.tour-hotspot')
      await page.$eval('.tour-viewer',n=>n.scrollIntoView({block:'center'}))
      const markerBefore=await page.$eval('.tour-hotspot',n=>n.getBoundingClientRect().left)
      const viewerBox=await (await page.$('.tour-viewer canvas')).boundingBox()
      const dragStart={x:viewerBox.x+viewerBox.width*.25,y:viewerBox.y+viewerBox.height*.5},dragEnd={x:dragStart.x+45,y:dragStart.y+10}
      await page.mouse.move(dragStart.x,dragStart.y);await page.mouse.down();await page.mouse.move(dragEnd.x,dragEnd.y,{steps:4});await page.mouse.up()
      assert.ok(Math.abs(await page.$eval('.tour-hotspot',n=>n.getBoundingClientRect().left)-markerBefore)>5,'drag rotates view and reprojects hotspot')
      assert.equal(await page.$('[aria-label="热点目标房间"]'),null,'drag does not create another hotspot')
      await click(page,'放大 +')
      await page.click('.tour-hotspot'); await ready(page)
      assert.equal(await page.$eval('[aria-label="全景房间"]',n=>n.value),target)
      await page.select('[aria-label="全景房间"]',generated.levels[0]==='upper-tour'?'upper-room':'bed2'); await ready(page)
      await page.$eval('.tour-viewer',n=>n.scrollIntoView({block:'center'}))
      await page.screenshot({path:join(output,`viewer-${viewport.width}.png`)})
      assert.equal(aiWrites,0,'generating and viewing the original tour uses no AI')
      await click(page,'结束热点编辑')
      const currentTour = () => page.evaluate(async () => (await import('/src/state/panoramaTour.ts')).usePanoramaTour.getState().tour)
      const original = await currentTour()
      await click(page,'AI 写实全景')
      await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('mock panorama render failed'))
      assert.ok(JSON.stringify(await currentTour()) === JSON.stringify(original),'failed render preserves tour')
      const renderedImage = width => page.evaluate(width => {
        const canvas = document.createElement('canvas')
        canvas.width=width; canvas.height=1024
        const ctx=canvas.getContext('2d'); ctx.fillStyle='#336699'; ctx.fillRect(0,0,width,1024)
        return canvas.toDataURL('image/png')
      }, width)
      mockPanorama = await renderedImage(1536)
      await click(page,'AI 写实全景')
      await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('2:1'))
      assert.ok(JSON.stringify(await currentTour()) === JSON.stringify(original),'wrong aspect preserves tour')
      mockPanorama = await renderedImage(2048)
      await click(page,'AI 写实全景')
      await page.waitForFunction(() => [...document.querySelectorAll('dialog button')].some(b => b.textContent.includes('使用这张全景')))
      const activeId = await page.$eval('[aria-label="全景房间"]', n => n.value)
      const source = original.nodes.find(n => n.id === activeId)
      assert.equal(renderRequests.length,3)
      for (const request of renderRequests) {
        assert.equal(request.provider,'codex'); assert.equal(request.aspect,'2:1')
        assert.ok(request.image === source.image,'AI input is the active panoramic room')
      }
      assert.ok(JSON.stringify(await currentTour()) === JSON.stringify(original),'preview preserves tour until applied')
      await click(page,'使用这张全景'); await ready(page)
      const applied = await currentTour(), changed = applied.nodes.find(n => n.id === activeId)
      assert.ok(changed.image.startsWith('data:image/jpeg;base64,') && changed.image !== source.image,'new image applied as JPEG')
      assert.ok(JSON.stringify(applied.nodes.map(n => n.id === activeId ? {...n,image:source.image} : n)) === JSON.stringify(original.nodes),'only active room image changes, preserving hotspots')
      const roundtrip=await page.evaluate(async()=>{
        const {usePanoramaTour}=await import('/src/state/panoramaTour.ts'),{tourBlob,readTour}=await import('/src/lib/panorama.ts')
        const t=usePanoramaTour.getState().tour,b=tourBlob(t),restored=await readTour(new File([b],'tour.home3d-tour'))
        return JSON.stringify(t)===JSON.stringify(restored)
      });assert.equal(roundtrip,true)
      // Chrome locks partial downloads on Windows; keep them outside Vite's watched tree.
      const downloadPath=await mkdtemp(join(tmpdir(),'home3d-tour-'))
      const downloadClient=await page.createCDPSession()
      await downloadClient.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath})
      await click(page,'导出漫游')
      let exported
      for(let attempt=0;attempt<100;attempt++){
        try{exported=JSON.parse(await readFile(join(downloadPath,'全景漫游.home3d-tour'),'utf8'));break}catch{await new Promise(r=>setTimeout(r,50))}
      }
      assert.equal(exported?.nodes.length,2,'actual downloaded file')
      assert.ok(exported.nodes.find(n => n.id === activeId).image === changed.image,'export contains applied render')
      await writeFile(join(downloadPath,'invalid.home3d-tour'),JSON.stringify({...exported,version:999}))
      const filePicker=await page.$('dialog input[type=file]')
      await filePicker.uploadFile(join(downloadPath,'invalid.home3d-tour'))
      await page.waitForFunction(()=>document.querySelector('dialog [role=alert]')?.textContent.includes('不支持的版本'))
      assert.equal(await page.evaluate(async()=>{const{usePanoramaTour}=await import('/src/state/panoramaTour.ts');return usePanoramaTour.getState().tour.nodes[0].hotspots.length}),1,'failed import preserves hotspots')
      await filePicker.uploadFile(join(downloadPath,'全景漫游.home3d-tour'))
      await page.waitForFunction(()=>document.querySelector('[aria-label="全景房间"]')?.disabled === false && !document.querySelector('dialog [role=alert]'))
      await ready(page)
      await downloadClient.detach()
      await unlink(join(downloadPath,'invalid.home3d-tour'));await unlink(join(downloadPath,'全景漫游.home3d-tour'));await rmdir(downloadPath)
      await click(page,'关闭 Close'); await click(page,'全景漫游','.topbar'); await ready(page)
      await click(page,'编辑热点')
      await click(page,'删除热点'); assert.equal(await page.$('.tour-hotspot'),null)
      // Reuse the generated direction image to check the sphere mapping, not just the export shader.
      {
        await page.evaluate(async()=>{const {usePanoramaTour}=await import('/src/state/panoramaTour.ts');const t=usePanoramaTour.getState().tour;window.__keptTour=t;usePanoramaTour.getState().setTour({...t,nodes:t.nodes.map(n=>({...n,image:window.__directionImage,hotspots:[]}))})})
        await ready(page)
        const shot=await (await page.$('.tour-viewer canvas')).screenshot({encoding:'base64'})
        const colors=await page.evaluate(async(data)=>{const b=await createImageBitmap(await(await fetch('data:image/png;base64,'+data)).blob()),c=document.createElement('canvas');c.width=b.width;c.height=b.height;const ctx=c.getContext('2d');ctx.drawImage(b,0,0);b.close();return [.05,.5,.95].map(x=>[...ctx.getImageData(Math.floor(c.width*x),Math.floor(c.height*.5),1,1).data].slice(0,3))},shot)
        const expected=[[0,255,0],[0,255,255],[255,0,0]]
        colors.forEach((rgb,i)=>rgb.forEach((v,j)=>assert.ok(Math.abs(v-expected[i][j])<20,`viewer orientation ${i}: ${rgb}`)))
        await page.evaluate(async()=>{const{usePanoramaTour}=await import('/src/state/panoramaTour.ts');usePanoramaTour.getState().setTour(window.__keptTour)})
        await ready(page)
      }
      await click(page,'观看点设置')
      await page.evaluate(()=>{[...document.querySelectorAll('dialog button')].find(b=>b.textContent.includes('生成全景')).click();requestAnimationFrame(()=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent.includes('取消生成'))?.click())})
      await page.waitForFunction(()=>document.querySelector('dialog[open] [role=alert]')?.textContent.includes('已取消'))
      await page.evaluate(async()=>{const {usePanoramaCapture}=await import('/src/three/panoramaState.ts'); if(usePanoramaCapture.getState().levelId!==null)throw Error('capture not restored')})
      await page.evaluate(()=>{const gl=window.__three.get().gl;window.__originalRender=gl.render;gl.render=function(scene,camera){if(camera.parent?.type==='CubeCamera')throw Error('simulated capture failure');return window.__originalRender.call(this,scene,camera)}})
      await click(page,'生成全景')
      await page.waitForFunction(()=>document.querySelector('dialog[open] [role=alert]')?.textContent.includes('simulated capture failure'))
      await page.evaluate(()=>{window.__three.get().gl.render=window.__originalRender})
      assert.ok((await currentTour()).nodes[0].image === applied.nodes[0].image,'failed capture preserves tour')
      assert.deepEqual(await page.evaluate(()=>window.__store.getState().home),setup.home)
      assert.deepEqual(await page.evaluate(()=>window.__store.getState().furniture),setup.furniture)
      const layout=await page.$eval('dialog[open]',d=>({overflow:d.scrollWidth>d.clientWidth,footer:d.querySelector('footer').getBoundingClientRect().bottom<=innerHeight,small:[...d.querySelectorAll('button')].some(b=>b.getBoundingClientRect().height<43.9)}))
      assert.deepEqual(layout,{overflow:false,footer:true,small:false});assert.equal(aiWrites,3);assert.deepEqual(errors,[])
      console.log(`Panorama UI: ${viewport.width}x${viewport.height} passed`)
    } finally {await context.close()}
  }
} finally {await browser.close()}
