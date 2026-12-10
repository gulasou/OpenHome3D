import assert from 'node:assert/strict'
import { createServer } from 'vite'

const memory = new Map()
globalThis.localStorage = { getItem: k => memory.get(k) ?? null, setItem: (k,v) => memory.set(k,v), removeItem: k => memory.delete(k) }
globalThis.window = { localStorage }
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false }, appType: 'custom' })
try {
  const { useStore: store } = await vite.ssrLoadModule('/src/state/store.ts')
  const { getModel, defaultParams, footprintOf, registerUpload } = await vite.ssrLoadModule('/src/models/registry.ts')
  const { architectureToHome } = await vite.ssrLoadModule('/src/gen/importArchitecture.ts')
  const s = () => store.getState()
  const room = { id: 'a', name: '客厅', type: 'living', rect: { x: 12, z: -8, w: 10, d: 10 }, salt: 0, partitionHeight: 0 }
  const home = { rooms: [room, { ...room, id: 'b', rect: { ...room.rect, x: 30 } }], openings: [] }
  const item = (id, modelId, position, rotationY = 0, scale = 1) => ({ id, modelId, roomId: 'a', label: id, position, rotationY, scale, params: defaultParams(getModel(modelId)), source: 'generated' })
  const a = item('a-item', 'builtin:coffee-table', [-2,-2], Math.PI / 4, 1.2)
  a.params.Width = 1.5
  const b = item('b-item', 'builtin:sofa', [1,1], Math.PI / 2, .8)
  const seed = (nextHome = home, items = [a,b]) => store.setState({ home: nextHome, furniture: structuredClone(items), structureNotice: null })
  const bounds = f => {
    const [w,d] = footprintOf(getModel(f.modelId), f.params, f.scale), c = Math.abs(Math.cos(f.rotationY)), t = Math.abs(Math.sin(f.rotationY))
    return { x:f.position[0], z:f.position[1], w:w*c+d*t, d:w*t+d*c }
  }
  const edges = f => { const b=bounds(f); return { left:b.x-b.w/2, centerX:b.x, right:b.x+b.w/2, top:b.z-b.d/2, centerZ:b.z, bottom:b.z+b.d/2 } }
  for (const mode of ['left','centerX','right','top','centerZ','bottom']) {
    seed(); const reference = s().furniture[1]
    s().alignFurniture(a.id,b.id,mode)
    const aligned = s().furniture[0]
    assert.ok(Math.abs(edges(aligned)[mode]-edges(b)[mode]) < 1e-8, mode)
    assert.equal(aligned.position[['left','centerX','right'].includes(mode)?1:0], -2, 'other axis unchanged')
    assert.equal(aligned.source,'manual'); assert.equal(aligned.rotationY,a.rotationY)
    assert.equal(aligned.scale,a.scale); assert.deepEqual(aligned.params,a.params)
    assert.equal(s().furniture[1],reference,'reference is never moved')
    s().undo(); assert.deepEqual(s().furniture[0],a)
    s().redo(); assert.deepEqual(s().furniture[0],aligned)
    s().alignFurniture(a.id,b.id,mode); s().undo(); assert.deepEqual(s().furniture[0],a,'same alignment adds no history')
    s().alignFurniture(a.id,'missing',mode); assert.equal(s().canRedo,true,'invalid target preserves redo')
  }
  seed(); s().alignFurniture(a.id,null,'centerX'); s().alignFurniture(a.id,null,'centerZ')
  assert.deepEqual(s().furniture[0].position,[0,0], 'room-local center in offset room')
  const saved = s().exportProject(); assert.equal(s().importProject(saved),null)
  assert.deepEqual(s().furniture.find(f => f.modelId === a.modelId).position,[0,0])
  assert.deepEqual(JSON.parse(memory.get('openhome3d')).state.furniture.find(f => f.modelId === a.modelId).position,[0,0])
  seed(home,[a,{...b,roomId:'b'}]); const unchanged=s().furniture
  s().alignFurniture(a.id,b.id,'left'); assert.equal(s().furniture,unchanged,'cross-room target rejected')
  s().alignFurniture(a.id,a.id,'left'); assert.equal(s().furniture,unchanged,'self target rejected')
  seed(home,[a,{...b, position:[-4.8,1], scale:.1}]); const before=s().furniture
  s().alignFurniture(a.id,b.id,'right'); assert.equal(s().furniture,before,'out of room rejected without clamping')
  assert.match(s().structureNotice,/对齐位置/)
  registerUpload({ id:'upload:alignment',name:'Uploaded',brand:'UPLOAD',kind:'upload',type:'TABLES',footprint:[1.8,.6],height:1,file:'unused' })
  seed(home,[item('upload','upload:alignment',[-2,-2],.3,.5),b]); s().alignFurniture('upload',b.id,'left')
  assert.ok(Math.abs(edges(s().furniture[0]).left-edges(b).left)<1e-8,'uploaded bounds/scale supported')
  const stove = item('stove','kenney:kitchen-stove',[-2,0]), cabinet = item('cabinet','kenney:kitchen-cabinet',[1,1])
  seed(home,[stove,cabinet])
  assert.equal(s().placeOnFurniture(stove.id,stove.id),false)
  assert.equal(s().placeOnFurniture(stove.id,cabinet.id),true)
  assert.equal(s().placeOnFurniture(cabinet.id,stove.id),false)
  s().moveFurniture(cabinet.id,2,1)
  assert.deepEqual(s().furniture[0].position,[2,1])
  s().rotateFurniture(cabinet.id,Math.PI/2)
  assert.equal(s().furniture[0].rotationY,Math.PI/2)
  s().setFurnitureDimensions(cabinet.id,[1,.9,.8])
  s().moveFurniture(stove.id,2.2,.75)
  const offCenter = s().furniture[0]
  assert.ok(Math.abs(offCenter.supportOffset[0]-.25)<1e-8 && Math.abs(offCenter.supportOffset[1]-.25)<1e-8)
  s().moveFurniture(stove.id,100,100)
  assert.deepEqual(s().furniture[0].supportOffset,[-.5,.5],'the center stops at the rotated worktop edge')
  s().undo(); assert.deepEqual(s().furniture[0],offCenter)
  s().moveFurniture(cabinet.id,-1,-1)
  s().rotateFurniture(cabinet.id,0)
  s().setFurnitureDimensions(cabinet.id,[2,.9,1])
  const placed = s().furniture[0]
  assert.ok(Math.abs(placed.position[0]+.5)<1e-8 && Math.abs(placed.position[1]+.75)<1e-8)
  const stacked = s().exportProject()
  assert.equal(s().importProject(stacked),null)
  assert.equal(s().furniture[0].supportId,cabinet.id)
  assert.ok(s().importProject(stacked.replace('"supportId": "cabinet"','"supportId": "missing"')))
  assert.deepEqual(s().furniture[0].position,placed.position)
  const invalid = JSON.parse(stacked)
  invalid.furniture[0].supportOffset = [.6,0]
  assert.ok(s().importProject(JSON.stringify(invalid)))
  assert.equal(s().placeOnFurniture(stove.id,null),true)
  assert.equal(s().furniture[0].supportOffset,undefined)
  assert.notDeepEqual(s().furniture[0].position,s().furniture[1].position)
  s().undo()
  assert.equal(s().furniture[0].supportId,cabinet.id)
  s().removeFurniture(cabinet.id)
  assert.equal(s().furniture[0].supportId,undefined)
  s().undo()
  assert.equal(s().furniture[0].supportId,cabinet.id)
  const plan = { version:1, levels:[{id:'level',name:'一层',elevation:0,height:3}],
    spaces:[{id:'a',name:'凹角房间',type:'living',kind:'room',levelId:'level',polygon:[[0,0],[8,0],[8,2],[2,2],[2,8],[0,8]]}],
    walls:[],openings:[],furniture:[],dimensions:[],warnings:[],source:{width:800,height:800,bounds:[0,0,800,800],scale:.01,confidence:1} }
  const irregular = architectureToHome(plan), small = item('small','builtin:chair',[-3,2],0,.3)
  seed(irregular,[small]); const previous=s().furniture
  s().alignFurniture(small.id,null,'centerX'); assert.equal(s().furniture,previous,'concavity is not treated as rectangular floor')
  plan.spaces[0].polygon=[[0,0],[8,0],[8,8],[0,8]]
  plan.walls=[{id:'diagonal',levelId:'level',start:[2,2],end:[6,6],thickness:.2,height:3,kind:'interior'}]
  seed(architectureToHome(plan),[{...small,position:[-2,0]}]); const wallBefore=s().furniture
  s().alignFurniture(small.id,null,'centerX'); assert.equal(s().furniture,wallBefore,'diagonal wall rejects exact center')
  seed({...home,rooms:[{...room,partitionHeight:1.5}]},[{...small,position:[-3,2]}]); const partitionBefore=s().furniture
  // Align to a reference whose center lies across the partition; the source must remain in place.
  store.setState({furniture:[...partitionBefore,{...b,position:[1,-1.5]}]})
  const partitionItems=s().furniture; s().alignFurniture(small.id,b.id,'centerZ')
  assert.equal(s().furniture,partitionItems,'ordinary partition protected')
  seed(home,[{...a,wallMount:{host:{kind:'room',side:'n'},side:1,offset:2,bottom:1}},b])
  const mounted=s().furniture; s().alignFurniture(a.id,b.id,'left'); assert.equal(s().furniture,mounted,'wall installation is not detached by alignment')
  console.log('Furniture alignment and stacking: geometry, invalid targets, support movement and rotation, deletion, undo, project roundtrip and persistence passed.')
} finally { await vite.close() }
