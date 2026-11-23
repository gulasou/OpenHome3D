import assert from 'node:assert/strict'
import { appUrl, launchBrowser, preparePage } from './lib/browser.mjs'
const browser=await launchBrowser()
try {
  const page=await browser.newPage();await page.setViewport({width:1440,height:1000})
  const errors=await preparePage(page)
  await page.goto(appUrl(),{waitUntil:'networkidle0'});await page.waitForSelector('.loading-veil',{hidden:true})
  await page.evaluate(async()=>{
    const T=await import('/node_modules/three/build/three.module.js')
    const {GLTFExporter}=await import('/node_modules/three/examples/jsm/exporters/GLTFExporter.js')
    const source=new T.Group().add(new T.Mesh(new T.BoxGeometry(.4,.7,.2),new T.MeshStandardMaterial()))
    const data=await new GLTFExporter().parseAsync(source,{binary:true})
    await (await import('/node_modules/idb-keyval/dist/index.js')).set('model:upload:dimensions',new Blob([data]))
    window.__store.getState().addUpload({id:'upload:dimensions',kind:'upload',brand:'MY UPLOADS',name:'Dimensions',type:'DECOR',footprint:[.4,.2],height:.7,wallMountConfig:{turn:0,size:[.4,.7,.2]}})
  })
  for(const modelId of ['builtin:sofa','upload:dimensions']) {
    await page.evaluate(async modelId=>{
      const {defaultParams,getModel}=await import('/src/models/registry.ts')
      window.__store.setState({home:{rooms:[{id:'r',name:'Test',type:'living',rect:{x:0,z:0,w:8,d:8},partitionHeight:0,salt:0}],openings:[]},furniture:[{id:'sized',modelId,roomId:'r',position:[0,0],rotationY:0,scale:1,params:defaultParams(getModel(modelId)),label:'Test',source:'manual'}],activeRoomId:'r',selectedId:'sized'})
    },modelId)
    await page.waitForSelector('[aria-label="实际宽度（米）"]')
    const before=await page.$eval('[aria-label="实际高度（米）"]',el=>Number(el.value))
    const width=await page.$('[aria-label="实际宽度（米）"]')
    await width.click({clickCount:3});await page.keyboard.press('Backspace');await width.type('1.2');await page.keyboard.press('Enter')
    await page.waitForFunction(()=>window.__store.getState().furniture[0].dimensions?.[0]===1.2)
    await page.waitForSelector('[aria-label="实际高度（米）"]')
    assert.ok(Math.abs(await page.$eval('[aria-label="实际高度（米）"]',el=>Number(el.value))-before)<.011)
    const height=await page.$('[aria-label="实际高度（米）"]')
    await height.click({clickCount:3});await page.keyboard.press('Backspace');await height.type('1.5');await page.keyboard.press('Enter')
    await page.waitForFunction(()=>window.__store.getState().furniture[0].dimensions?.[1]===1.5)
    const length=await page.waitForSelector('[aria-label="实际长度（米）"]')
    await length.click({clickCount:3});await page.keyboard.press('Backspace');await length.type('0.6');await page.keyboard.press('Enter')
    await page.waitForFunction(()=>window.__store.getState().furniture[0].dimensions?.[2]===0.6)
    await page.waitForFunction(async()=>{
      const T=await import('/node_modules/three/build/three.module.js'),g=window.__three.get().scene.getObjectByName('furniture:sized').children[0].clone(true)
      g.updateMatrixWorld(true);const size=new T.Box3().setFromObject(g).getSize(new T.Vector3())
      return Math.abs(size.x-1.2)<1e-5&&Math.abs(size.y-1.5)<1e-5&&Math.abs(size.z-0.6)<1e-5
    })
    if(modelId.startsWith('upload'))assert.equal(await page.evaluate(()=>window.__store.getState().mountFurniture('sized',{host:{kind:'room',side:'n'},side:1,offset:4,bottom:1})),true)
    const packed=await page.evaluate(async()=>(await import('/src/lib/projectPackage.ts')).exportCompleteProject())
    await page.evaluate(async packed=>(await import('/src/lib/projectPackage.ts')).importCompleteProject(packed),packed)
    assert.deepEqual(await page.evaluate(()=>window.__store.getState().furniture[0].dimensions),[1.2,1.5,0.6])
    await page.reload({waitUntil:'networkidle0'})
    assert.deepEqual(await page.evaluate(()=>window.__store.getState().furniture[0].dimensions),[1.2,1.5,0.6])
  }
  assert.deepEqual(errors,[])
  console.log('Furniture dimensions: independent UI width/height/length, rendered bounds, uploaded wall mount, package roundtrip and reload passed')
} finally {await browser.close()}
