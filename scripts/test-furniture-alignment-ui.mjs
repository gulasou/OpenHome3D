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
  assert.deepEqual(errors,[])
  console.log('Alignment desktop UI: reference selection, edges, centering, undo/redo, deleted reference, full project and refresh passed; AI mocked.')
} finally { await browser.close() }
