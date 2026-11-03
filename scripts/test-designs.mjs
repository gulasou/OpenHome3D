import assert from 'node:assert/strict'
import { createServer } from 'vite'

const memory = new Map()
globalThis.localStorage = { getItem:k=>memory.get(k)??null, setItem:(k,v)=>memory.set(k,v), removeItem:k=>memory.delete(k) }
globalThis.window = { localStorage }
const vite = await createServer({configFile:false,optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,hmr:false},appType:'custom'})
try {
  const {useStore:store}=await vite.ssrLoadModule('/src/state/store.ts')
  const {currentDesigns}=await vite.ssrLoadModule('/src/state/designs.ts')
  const s=()=>store.getState()
  s().newRoom(); store.setState({furniture:[]})
  s().addFurniture('builtin:coffee-table',[0,0])
  const item=s().selectedId, initial=s().furniture, home=s().home
  s().duplicateDesign()
  const [a,b]=s().designs
  assert.equal(s().activeDesignId,b.id); assert.equal(a.name,'方案 A'); assert.equal(b.name,'方案 B')
  s().moveFurniture(item,.5,.5); s().setStructure({wallColor:'#113355',floorColor:'#ffaa55'})
  s().setWallTexture({key:'wall-texture:b',widthM:2})
  s().setCeilingTexture({key:'wall-texture:ceiling',widthM:3})
  s().setRoomFinish(s().activeRoomId,{wallColor:'#aabbcc',floorTexture:null})
  const bFurniture=s().furniture
  s().selectDesign(a.id)
  assert.equal(s().furniture,initial); assert.equal(s().wallTexture,null)
  assert.equal(s().ceilingTexture,null)
  assert.deepEqual(s().roomFinishes,{})
  assert.equal(s().home,home)
  s().selectDesign(b.id)
  assert.equal(s().furniture,bFurniture); assert.equal(s().wallColor,'#113355')
  assert.equal(s().floorColor,'#ffaa55'); assert.equal(s().wallTexture.widthM,2)
  assert.equal(s().ceilingTexture.widthM,3)
  s().undo(); assert.equal(s().activeDesignId,a.id)
  s().redo(); assert.equal(s().activeDesignId,b.id)
  s().undo(); s().selectDesign(a.id); assert.equal(s().canRedo,true,'same variant is not an edit')
  s().redo()
  s().renameDesign(b.id,'温暖木色'); assert.equal(s().designs[1].name,'温暖木色')
  s().renameDesign(b.id,'方案 A'); assert.equal(s().designs[1].name,'温暖木色','duplicate name rejected')
  s().removeDesign(b.id); assert.equal(s().activeDesignId,a.id); assert.equal(s().furniture,initial)
  s().undo(); assert.equal(s().activeDesignId,b.id); assert.equal(s().furniture,bFurniture)
  s().removeDesign(a.id); assert.equal(s().activeDesignId,b.id); assert.equal(s().designs.length,1)
  s().removeDesign(b.id); assert.equal(s().designs.length,1,'last variant cannot be removed')
  s().undo()
  const persisted=JSON.parse(memory.get('openhome3d')).state
  assert.equal(persisted.designs.length,2)
  assert.deepEqual(persisted.designs.find(d=>d.id===b.id).scene.furniture,bFurniture,'active scene persisted fresh')
  assert.equal('planImageUrl' in persisted.designs[0].scene,false,'no image bytes in localStorage')
  // Structural edits are local to this variant, so retained furniture is not reinterpreted on another floor plan.
  s().setRoomRect(s().activeRoomId,{...s().home.rooms[0].rect,w:8})
  s().selectDesign(a.id); assert.equal(s().home,home)
  s().selectDesign(b.id); assert.equal(s().home.rooms[0].rect.w,8)
  const before=currentDesigns(s())
  s().newRoom(); assert.deepEqual(s().designs,[]); assert.equal(s().activeDesignId,null)
  s().undo(); assert.deepEqual(currentDesigns(s()),before,'new plan undo restores comparison set')
  const light=s().exportProject(); assert.equal('designs' in JSON.parse(light),false)
  assert.equal(s().importProject(light),null); assert.deepEqual(s().designs,[])
  s().undo(); assert.deepEqual(currentDesigns(s()),before)
  s().addUpload({id:'upload:design-test',name:'Test',brand:'MY UPLOADS',kind:'upload',type:'OTHER',footprint:[.5,.5],height:.5})
  s().addFurniture('upload:design-test'); s().duplicateDesign()
  s().removeUpload('upload:design-test')
  assert.ok(currentDesigns(s()).every(d=>d.scene.furniture.every(f=>f.modelId!=='upload:design-test')),'removed model cannot reappear from inactive variant')
  console.log('Design variants: isolated furniture/finishes/structure, live saving, switch/delete/rename, undo/redo, persistence, replacement and upload deletion passed.')
} finally { await vite.close() }
