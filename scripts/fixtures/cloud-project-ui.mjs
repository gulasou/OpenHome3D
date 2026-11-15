import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function exerciseCloudProjects(page, service, mode, output) {
  const click = async (text, root = 'dialog[open]') => {
    const handle = await page.evaluateHandle(({ text,root }) => [...document.querySelectorAll(`${root} button`)].find(node => node.textContent.includes(text)), { text,root })
    assert.ok(handle.asElement(), `Missing cloud button ${text}`); await handle.asElement().click(); await handle.dispose()
  }
  const wait = text => page.waitForFunction(text => document.querySelector('dialog[open]')?.textContent.includes(text), {}, text).catch(async error => {
    console.error('Cloud UI expected:',text,await page.$eval('dialog[open]', node => node.textContent)); throw error
  })
  const setTitle = async title => {
    await page.waitForSelector('[aria-label="云端工程名称"]', { visible:true })
    await page.click('[aria-label="云端工程名称"]', { clickCount:3 }); await page.keyboard.press('Backspace'); await page.type('[aria-label="云端工程名称"]', title)
  }
  await page.evaluate(() => { window.__cloudOriginal = window.__store.getState() })
  try {
    if (mode === 'development') {
      await page.evaluate(async () => {
        const s = () => window.__store.getState()
        const { allModels } = await import('/src/models/registry.ts')
        const { set } = await import('/node_modules/idb-keyval/dist/index.js')
        const { MODEL_BLOB_KEY } = await import('/src/three/runtime.ts')
        const def = allModels().find(model => model.kind==='glb'&&model.type==='SEATING')
        const upload = { ...def, id:'upload:cloud-ui', name:'Cloud model', brand:'MY UPLOADS', kind:'upload' }; delete upload.file
        const blob = await (await fetch(def.file)).blob()
        await set(MODEL_BLOB_KEY(upload.id),blob); s().addUpload(upload); s().addFurniture(upload.id)
        const canvas=document.createElement('canvas'); canvas.width=canvas.height=8
        const context=canvas.getContext('2d'); context.fillStyle='#8855bb'; context.fillRect(0,0,8,8)
        const image=canvas.toDataURL('image/jpeg'); await set('wall-texture:cloud-ui',image)
        s().setWallTexture({key:'wall-texture:cloud-ui',widthM:1.2}); s().setFloorTexture({key:'wall-texture:cloud-ui',widthM:2})
        s().duplicateDesign()
      })
      await click('保存到云端 Cloud save','body'); await wait('新建云端工程')
      await setTitle('跨设备完整工程'); await click('保存到云端')
      await wait('跨设备完整工程'); await page.waitForSelector('.cloud-project-card')
      const saved=[...service.projects.values()].find(p=>p.title==='跨设备完整工程')
      assert.ok(saved)
      const packed=JSON.parse(await service.files.get(saved.object_path).text())
      assert.equal(packed.models.length,1); assert.equal(packed.designs.items.length,2)
      assert.equal(packed.wallTexture.widthM,1.2); assert.equal(packed.floorTexture.widthM,2)
      await click('关闭 Close')
    }
    const localBefore=await page.evaluate(()=>window.__store.getState().exportProject())
    await click('我的云端工程 My projects','body'); await wait('跨设备完整工程')
    await click('打开 Open'); await wait('确认后将替换本机当前工程')
    assert.equal(await page.evaluate(()=>window.__store.getState().exportProject()),localBefore,'download does not replace scene')
    await click('返回列表 Back'); await wait('跨设备完整工程')
    assert.equal(await page.evaluate(()=>window.__store.getState().exportProject()),localBefore,'cancel leaves scene intact')
    await click('打开 Open'); await wait('确认后将替换本机当前工程'); await click('确认打开工程')
    await page.waitForSelector('dialog[open]',{hidden:true})
    const restored=await page.evaluate(async()=>{
      const s=window.__store.getState(); const {get}=await import('/node_modules/idb-keyval/dist/index.js')
      const model=s.furniture.find(f=>f.label==='Cloud model'); const {MODEL_BLOB_KEY}=await import('/src/three/runtime.ts')
      return {model:!!model,bytes:model?(await get(MODEL_BLOB_KEY(model.modelId))).size:0,designs:s.designs.length,wall:s.wallTexture?.widthM,floor:s.floorTexture?.widthM}
    })
    assert.deepEqual({...restored,bytes:restored.bytes>0}, {model:true,bytes:true,designs:2,wall:1.2,floor:2})
    await page.evaluate(()=>window.__store.getState().undo())
    assert.equal(await page.evaluate(()=>window.__store.getState().exportProject()),localBefore,'cloud import is one undo')
    await click('我的云端工程 My projects','body'); await wait('跨设备完整工程')
    const saved=[...service.projects.values()].find(p=>p.title==='跨设备完整工程')
    const originalBlob=service.files.get(saved.object_path)
    const bad=JSON.parse(await originalBlob.text()); bad.scene.wallColor='not-a-color'
    const badBlob=new Blob([JSON.stringify(bad)],{type:'application/json'})
    service.files.set(saved.object_path,badBlob); service.projects.set(saved.id,{...saved,byte_size:badBlob.size})
    await click('打开 Open'); await wait('确认后将替换本机当前工程'); await click('确认打开工程'); await wait('工程包无效')
    assert.equal(await page.evaluate(()=>window.__store.getState().exportProject()),localBefore,'invalid file never overwrites scene')
    service.files.set(saved.object_path,originalBlob); service.projects.set(saved.id,saved)
    await click('返回列表 Back'); await wait('跨设备完整工程')
    await click('重命名 Rename'); await setTitle('更新名称'); await click('确认重命名'); await wait('更新名称')
    await click('保存到此工程'); await wait('确认后替换这个云端工程')
    const current=service.projects.get(saved.id)
    service.projects.set(saved.id,{...current,revision:current.revision+1})
    await click('确认覆盖保存'); await wait('刷新列表')
    assert.equal(service.projects.get(saved.id).object_path,saved.object_path,'conflicting overwrite preserves old blob')
    await click('返回列表 Back'); await wait('更新名称')
    await page.screenshot({path:join(output,`${mode}-cloud-projects.png`)})
    if(mode==='desktop') {
      await click('删除 Delete'); await wait('确认后永久删除'); await click('确认删除云端工程'); await wait('暂无云端工程')
      assert.equal(service.projects.size,0)
    } else {
      // Restore the display name so a second, fresh device can discover the same uploaded package.
      const row=service.projects.get(saved.id); service.projects.set(saved.id,{...row,title:'跨设备完整工程'})
    }
    await click('关闭 Close')
    console.log(`Cloud project UI ${mode}: complete assets, explicit confirmation, cancel, undo, invalid file, rename, conflict and cross-device loading passed`)
  } finally { await page.evaluate(()=>window.__store.setState(window.__cloudOriginal)) }
}
