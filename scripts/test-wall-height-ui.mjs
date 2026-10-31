import assert from 'node:assert/strict'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'

const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = await preparePage(page)
  await page.evaluateOnNewDocument(()=>{
    if (!localStorage.getItem('openhome3d')) localStorage.setItem('openhome3d',JSON.stringify({version:2,state:{
      home:{rooms:[{id:'a',name:'测试',type:'living',rect:{x:0,z:0,w:5,d:5},salt:0,partitionHeight:0}],openings:[]},furniture:[],
    }}))
  })
  await page.goto(appUrl(), { waitUntil: 'networkidle0' })
  await page.waitForSelector('.loading-veil', { hidden: true })
  await page.evaluate(async () => {
    const { architectureToHome } = await import('/src/gen/importArchitecture.ts')
    const plan = {
      version: 1, levels: ['a','b'].map((id,i) => ({ id, name: id, elevation: i*4, height: 2.8 })),
      spaces: ['a','b'].map(id => ({ id, name: id, levelId: id, type: 'living', kind: 'room', polygon: [[0,0],[5,0],[5,5],[0,5]] })),
      walls: [
        { id:'outer', levelId:'a', start:[0,0], end:[5,0], thickness:.2, height:2.8, kind:'exterior' },
        { id:'inner', levelId:'a', start:[2,2], end:[4,4], thickness:.2, height:2.6, kind:'interior' },
        { id:'upper', levelId:'b', start:[0,0], end:[5,0], thickness:.2, height:3, kind:'exterior' },
        { id:'rail', levelId:'b', start:[0,5], end:[5,5], thickness:.2, height:1.1, kind:'railing' },
      ],
      openings:[{ id:'door', wallId:'outer', kind:'door', offset:1, width:.9, sill:0, height:2.1, operation:'hinged', hinge:'start', swing:1 }],
      furniture:[], dimensions:[], warnings:[], source:{width:500,height:500,bounds:[0,0,500,500],scale:.01,confidence:1},
    }
    window.__store.getState().importHome(architectureToHome(plan), undefined, [])
    window.__store.getState().setPlanTab('home')
  })
  const snapshot = () => page.evaluate(() => window.__store.getState().home.architecture)
  const edit = async (label,value) => {
    const input = await page.$(`input[aria-label="${label}"]`)
    await input.click({ clickCount: 3 }); await input.type(String(value)); await input.press('Enter')
  }
  const before = await snapshot()
  await edit('整套墙高 All wall heights',3.5)
  const after = await snapshot()
  assert.deepEqual(after.walls.map(w=>w.height),[3.5,3.5,3.5,1.1])
  assert.deepEqual(after.levels.map(l=>l.height),[3.5,3.5])
  assert.deepEqual(after.levels.map(l=>l.elevation),[0,4])
  assert.deepEqual(after.openings,before.openings)
  await page.evaluate(()=>window.__store.getState().undo())
  assert.deepEqual(await snapshot(),before)
  await page.evaluate(()=>window.__store.getState().redo())
  assert.deepEqual(await snapshot(),after)
  await edit('整套墙高 All wall heights',1.5)
  assert.deepEqual(await snapshot(),after,'door clearance rejects the entire edit')
  await page.evaluate(()=>{const input=document.querySelector('[aria-label="单墙高度 Selected wall height"]');input.closest('details').open=true})
  await edit('单墙高度 Selected wall height',3.2)
  assert.deepEqual((await snapshot()).walls.map(w=>w.height),[3.2,3.5,3.5,1.1])
  const saved = await snapshot()
  await page.evaluate(async()=>{
    const codec=await import('/src/lib/projectPackage.ts')
    await codec.importCompleteProject(await codec.exportCompleteProject())
  })
  assert.deepEqual(await snapshot(),saved)
  await page.reload({waitUntil:'networkidle0'})
  await page.evaluate(()=>window.__store.getState().setPlanTab('home'))
  await page.waitForSelector('[aria-label="整套墙高 All wall heights"]')
  assert.deepEqual(await snapshot(),saved)
  assert.deepEqual(errors,[])
  console.log('Wall height UI: all floors, slanted partitions, railing preservation, undo/redo, invalid height rollback, single wall, project roundtrip and refresh passed.')
} finally { await browser.close() }
