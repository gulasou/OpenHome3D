import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { readFile } from 'node:fs/promises'
import { NodeIO, getBounds } from '@gltf-transform/core'

const storage = new Map()
globalThis.localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) }
globalThis.window = { localStorage: globalThis.localStorage }
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true }, appType: 'custom' })
try {
  const { useStore: store } = await vite.ssrLoadModule('/src/state/store.ts')
  const { useWallMountDraft } = await vite.ssrLoadModule('/src/state/wallMountDraft.ts')
  const { WALL_MODELS, mountPose, resolveWallFurniture, mountSurfaces, mountAt, furnitureSize, furnitureOverlaps, blocksEye, canWallMount } = await vite.ssrLoadModule('/src/gen/wallMount.ts')
  const manifest = JSON.parse(await readFile('src/assets/manifest.json','utf8'))
  for(const [id,spec] of Object.entries(WALL_MODELS)) {
    if(id.startsWith('builtin:'))continue
    const model=manifest.find(m=>m.brand.toLowerCase()+':'+m.id===id),doc=await new NodeIO().read('public'+model.file),box=getBounds(doc.getRoot().listScenes()[0])
    const size=box.max.map((v,i)=>v-box.min[i]),scale=Math.min(model.footprint[0]/size[0],model.footprint[1]/size[2])
    spec.size.forEach((v,i)=>assert.ok(Math.abs(v-size[i]*scale)<1e-6,`${id} measured bounds`))
  }
  const { planJsonToHome } = await vite.ssrLoadModule('/src/gen/importPlan.ts')
  const home = { rooms: [{ id: 'r', name: 'Test', type: 'living', rect: { x: 0, z: 0, w: 6, d: 6 }, partitionHeight: 0, salt: 0 }], openings: [] }
  const item = { id: 'tv', modelId: 'builtin:tv', roomId: 'r', label: 'TV', position: [0,0], rotationY: 0, scale: 1, params: { Width: 1.1 }, source: 'manual' }
  const mount = { host: { kind: 'room', side: 'n' }, side: 1, offset: 3, bottom: 1 }
  const s = () => store.getState()
  store.setState({home,furniture:[item],activeRoomId:'r',wallHeight:3})
  s().setFurnitureDimensions(item.id,[1.4,.8,.2])
  assert.deepEqual(furnitureSize(s().furniture[0]),[1.4,.8,.2])
  s().undo();assert.equal(s().furniture[0].dimensions,undefined)
  s().redo();assert.deepEqual(s().furniture[0].dimensions,[1.4,.8,.2])
  const dimensionsLayout=s().exportProject()
  assert.equal(s().importProject(dimensionsLayout),null)
  assert.deepEqual(s().furniture[0].dimensions,[1.4,.8,.2])
  const sizedId=s().furniture[0].id
  s().mountFurniture(sizedId,mount)
  const fitted=s().furniture
  s().setFurnitureDimensions(sizedId,[1.4,4,.2]);assert.equal(s().furniture,fitted,'height cannot exceed wall')
  s().setFurnitureDimensions(sizedId,[-1,.8,.2]);assert.equal(s().furniture,fitted)
  const badDimensions=JSON.parse(dimensionsLayout);badDimensions.furniture[0].dimensions=[1,-1,1]
  assert.ok(s().importProject(JSON.stringify(badDimensions)));assert.equal(s().furniture,fitted)
  const { registerUpload, removeUpload, migrateUploadWallMount, getModel } = await vite.ssrLoadModule('/src/models/registry.ts')
  const plantModel = migrateUploadWallMount({ id:'upload:wall-plant-test', name:'wall_plant', kind:'upload', brand:'MY UPLOADS', type:'DECOR', footprint:[.2,.1], height:.35 })
  const plant = {...item,id:'plant',modelId:plantModel.id,params:{},wallMount:mount}
  assert.equal(canWallMount(plantModel.id, plantModel), true)
  assert.equal(canWallMount('upload:other', {...plantModel,name:'plant',wallMountConfig:null}), false)
  assert.equal(canWallMount(plantModel.id,migrateUploadWallMount({...plantModel,wallMountConfig:null})),false,'new explicit disabled wall_plant stays disabled')
  const importedPlant = resolveWallFurniture(home,[plant],3,[plantModel])[0]
  assert.ok(Math.abs(importedPlant.position[1]-(-3+.01+.05))<1e-8,'unregistered package model uses its own depth')
  registerUpload(plantModel)
  store.setState({home,furniture:[{...plant,wallMount:undefined}],activeRoomId:'r',wallHeight:3})
  assert.equal(s().mountFurniture(plant.id,mount),true)
  s().undo();assert.equal(s().furniture[0].wallMount,undefined)
  s().redo();assert.deepEqual(s().furniture[0],importedPlant)
  assert.equal(s().mountFurniture(plant.id,{...mount,bottom:2.9}),false)
  assert.deepEqual(s().furniture[0],importedPlant)
  assert.equal(s().unmountFurniture(plant.id),true)
  removeUpload(plantModel.id)
  const uploaded={...plantModel,id:'upload:settings',name:'Custom decor',wallMountConfig:null}
  s().addUpload(uploaded)
  for(const turn of [0,1,2,3]) {
    assert.equal(s().setUploadWallMount(uploaded.id,{turn,size:[.2,.35,.1]}),true)
    for(const side of ['n','s','w','e']) {
      const candidate={...item,modelId:uploaded.id,params:{},wallMount:{...mount,host:{kind:'room',side}},scale:2}
      const pose=mountPose(home,candidate,3)
      assert.ok(pose)
      assert.deepEqual(furnitureSize(pose),turn%2?[.2,.7,.4]:[.4,.7,.2])
    }
  }
  const config=getModel(uploaded.id).wallMountConfig
  store.setState({home,furniture:[{...item,modelId:uploaded.id,params:{}}],activeRoomId:'r',wallHeight:3})
  assert.equal(s().mountFurniture(item.id,mount),true)
  assert.equal(s().setUploadWallMount(uploaded.id,null),false)
  s().duplicateDesign()
  s().unmountFurniture(item.id)
  assert.equal(s().setUploadWallMount(uploaded.id,{turn:0,size:[.2,.35,.1]}),false,'inactive variant blocks direction edit')
  store.setState({designs:[],activeDesignId:null})
  assert.equal(s().setUploadWallMount(uploaded.id,null),true)
  s().addUpload({...uploaded,id:'upload:later'})
  s().undo()
  assert.deepEqual(getModel(uploaded.id).wallMountConfig,config)
  assert.ok(s().uploads.some(m=>m.id==='upload:later'),'undo preserves later upload')
  s().redo();assert.equal(getModel(uploaded.id).wallMountConfig,null)
  assert.equal(s().setUploadWallMount(uploaded.id,{turn:4,size:[.2,.35,.1]}),false)
  assert.equal(s().setUploadWallMount(uploaded.id,{turn:0,size:[.2,NaN,.1]}),false)
  const checkUnmount = (layout, pose) => {
    store.setState({ home: layout, furniture: [pose], activeRoomId: pose.roomId, wallHeight: 3 })
    assert.equal(s().unmountFurniture(pose.id), true, 'unmount with room for the restored depth')
    const floor = s().furniture[0], offset = (furnitureSize(floor)[2] - furnitureSize(pose)[2]) / 2
    assert.equal(floor.wallMount, undefined)
    assert.equal(floor.rotationY, pose.rotationY)
    assert.ok(Math.abs(floor.position[0] - pose.position[0] - Math.sin(pose.rotationY) * offset) < 1e-6)
    assert.ok(Math.abs(floor.position[1] - pose.position[1] - Math.cos(pose.rotationY) * offset) < 1e-6)
  }
  store.setState({ home, furniture: [item], activeRoomId: 'r', wallHeight: 3 })
  assert.equal(s().mountFurniture('tv', mount), true)
  let mounted = s().furniture[0]
  assert.equal(mounted.rotationY, 0); assert.ok(Math.abs(mounted.position[1] - (-3 + .01 + .035/2)) < 1e-6)
  assert.deepEqual(furnitureSize(mounted), [1.1, 1.1*9/16, .035])
  assert.equal(canWallMount('builtin:sofa'), false)
  s().undo(); assert.equal(s().furniture[0].wallMount, undefined); s().redo(); assert.deepEqual(s().furniture[0], mounted)
  for (const invalid of [{ ...mount, bottom: -1 }, { ...mount, bottom: 2.9 }, { ...mount, offset: .1 }, { ...mount, side: 0 }, { ...mount, host: { kind: 'wall', wallId: 'missing' } }]) {
    assert.equal(s().mountFurniture('tv', invalid), false); assert.deepEqual(s().furniture[0], mounted)
  }
  s().rotateFurniture('tv', 1); assert.equal(s().furniture[0].rotationY, 0)
  s().swapModel('tv', 'builtin:sofa'); assert.equal(s().furniture[0].modelId, 'builtin:tv')
  s().setParam('tv', 'Width', 10); assert.equal(s().furniture[0].params.Width, 1.1)
  s().setStructure({ wallHeight: 1.2 }); assert.equal(s().wallHeight, 3)
  s().moveFurniture('tv', 1, 0); assert.ok(Math.abs(s().furniture[0].wallMount.offset - 4) < 1e-6)
  s().setRoomRect('r', { x: 2, z: 0, w: 6, d: 6 }); assert.ok(Math.abs(s().furniture[0].position[0] - 1) < 1e-6)
  s().undo(); s().undo()
  s().addOpening({ a:'r', b:'exterior', side:'n', offset:3, width:1.2, kind:'window' }); assert.equal(s().home.openings.length, 0, 'reject a new window behind a TV')
  s().duplicateFurniture('tv'); assert.equal(s().furniture.length, 1); assert.equal(useWallMountDraft.getState().target.copy, true)
  useWallMountDraft.getState().stop(); assert.equal(s().furniture.length, 1)
  assert.equal(s().mountFurniture('tv', { ...mount, offset: 4.5 }, true), true); assert.equal(s().furniture.length, 2)
  s().undo(); assert.equal(s().furniture.length, 1)
  s().reshuffleFurniture(); assert.ok(s().furniture.find(f=>f.id==='tv')?.wallMount, 'shuffle preserves mounted furniture'); s().undo()
  const json = s().exportProject(); assert.equal(s().importProject(json), null); assert.deepEqual(s().furniture[0].wallMount, mount)
  const before = s().furniture
  const bad = JSON.parse(json); bad.furniture[0].wallMount.bottom = 99
  assert.ok(s().importProject(JSON.stringify(bad))); assert.equal(s().furniture, before)
  assert.ok(JSON.parse(storage.get('openhome3d')).state.furniture[0].wallMount)
  const at = s().furniture[0]
  const counter = { ...item, id:'counter', modelId:'builtin:tv-bench', position: [...at.position], params:{ Width:1.8, Depth:.5, Height:.45 } }
  store.setState({ furniture: [at, counter] })
  assert.equal(s().mountFurniture(at.id, { ...mount, bottom: .2 }), false)
  assert.equal(s().mountFurniture(at.id, { ...mount, bottom: 1.9 }), true)
  assert.equal(blocksEye(s().furniture[0]), false); assert.equal(blocksEye(at), true)
  const hanging = s().furniture[0]
  assert.equal(s().unmountFurniture(at.id), true, 'make room for the restored TV stand')
  assert.equal(s().furniture[0].wallMount, undefined)
  assert.ok(Math.abs(s().furniture[0].position[1] - (-3 + .01 + .25 / 2)) < 1e-6)
  s().undo(); assert.deepEqual(s().furniture[0], hanging)
  s().redo(); assert.equal(s().furniture[0].wallMount, undefined)
  const blocked = [hanging, { ...item, id:'desk', modelId:'builtin:desk', position:[0,-2.5], params:{Width:2,Depth:1,Height:.75} }]
  store.setState({ furniture: blocked })
  assert.equal(s().unmountFurniture(hanging.id), false, 'real furniture obstruction still prevents unmount')
  assert.equal(s().furniture, blocked, 'failed unmount preserves both position and mount')
  store.setState({ furniture: [{ ...item, modelId:'kenney:kitchen-cabinet-upper' }] })
  assert.equal(s().mountFurniture('tv', mount), true); assert.equal(s().unmountFurniture('tv'), true)
  assert.equal(s().furniture[0].wallMount, undefined)
  for (const side of ['n','s','w','e']) for (const scale of [.5, 2]) {
    const pose = mountPose(home, {...item, scale, wallMount:{...mount,host:{kind:'room',side}}}, 3)
    assert.ok(pose); checkUnmount(home, pose)
  }
  const partition = { ...home, rooms: [{ ...home.rooms[0], partitionHeight: 3 }] }
  for (const side of [1,-1]) {
    const m = { host:{ kind:'partition' }, side, offset:.7, bottom:1 }
    const pose = mountPose(partition, {...item,wallMount:m}, 3)
    assert.ok(pose); checkUnmount(partition, pose)
    assert.equal(mountPose(partition, {...item,wallMount:{...m,offset:1.8}}, 3), null)
  }
  const fixture = JSON.parse(await readFile(new URL('./fixtures/plan-precision.json', import.meta.url), 'utf8'))
  fixture.walls.push({ id:'diagonal', levelId:'L2', start:[600,700], end:[900,400], thickness:20, height:2.8, kind:'interior' })
  const arch = planJsonToHome(fixture).home, f = {...item, roomId:'bed2'}
  for (const side of [1,-1]) {
    const surface = mountSurfaces(arch, 'bed2', 3).find(s => s.host.wallId === 'diagonal' && s.side === side)
    const m = {host:surface.host,side,offset:2.1,bottom:1}
    const pose = mountPose(arch,{...f,wallMount:m},3)
    assert.ok(pose); assert.ok(Math.abs(Math.sin(pose.rotationY)) > .5)
    assert.equal(mountAt(surface,f,[surface.origin[0],100,surface.origin[1]]).bottom,2.8 - 1.1*9/16)
    assert.equal(resolveWallFurniture(arch,[pose],3)[0],pose)
    checkUnmount(arch, pose)
  }
  store.setState({ home:arch, furniture:[mountPose(arch,{...f,wallMount:{host:{kind:'wall',wallId:'diagonal'},side:1,offset:2.1,bottom:1}},3)], activeRoomId:'bed2' })
  const originalHome=s().home
  s().setArchitecture({...arch.architecture,walls:arch.architecture.walls.filter(w=>w.id!=='diagonal')})
  assert.equal(s().home,originalHome,'deleting a mounted host cannot silently drop furniture')
  const old=JSON.parse(json);delete old.furniture[0].wallMount
  store.setState({home,furniture:[item],activeRoomId:'r'})
  assert.equal(s().importProject(JSON.stringify(old)),null);assert.equal(s().furniture[0].wallMount,undefined)
  // Adding furniture next to a mounted piece picks clear floor instead of failing on the mounted footprint.
  store.setState({ home, furniture: [mountPose(home, { ...item, wallMount: { ...mount, offset: 1.2, bottom: 1 } }, 3)], activeRoomId: 'r', wallHeight: 3, structureNotice: null })
  const mountedTv = s().furniture[0]
  s().addFurniture('builtin:sofa')
  const addedSofa = s().furniture.find(f => f.modelId === 'builtin:sofa')
  assert.ok(addedSofa, 'adding floor furniture must not fail because of a wall-mounted neighbour')
  assert.ok(!furnitureOverlaps(home, addedSofa, mountedTv, s().furniture, 3), 'the first clear spot is used, not the room centre')
  const huge = { id: 'upload:huge-test', name: 'Huge', kind: 'upload', brand: 'MY UPLOADS', type: 'OTHER', footprint: [8, 6], height: 4, wallMountConfig: null }
  s().addUpload(huge)
  s().addFurniture(huge.id)
  assert.ok(s().furniture.some(f => f.modelId === huge.id), 'a model larger than the room is still added')
  console.log('Wall mount: walls, partitions, diagonal faces, door/window checks, height/overlap, state/history, copy preview, structural guards, layout and persistence passed')
} finally { await vite.close() }
