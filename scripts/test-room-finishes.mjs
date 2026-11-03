import assert from 'node:assert/strict'
import { createServer } from 'vite'
import * as THREE from 'three'

const memory = new Map()
globalThis.localStorage = { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: k => memory.delete(k) }
globalThis.window = { localStorage }
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false }, appType: 'custom' })
try {
  const { finishGeometry } = await vite.ssrLoadModule('/src/three/finishGeometry.ts')
  const { wallTextureUV } = await vite.ssrLoadModule('/src/three/wallTextureUV.ts')
  const { useStore: store } = await vite.ssrLoadModule('/src/state/store.ts')
  const { validateRoomFinishes } = await vite.ssrLoadModule('/src/state/roomFinishes.ts')
  const room = (id, x, z, w = 4, d = 4) => ({ id, name: id, type: 'living', rect: { x,z,w,d }, salt: 0, partitionHeight: 0 })
  const home = { rooms: [room('a', 0, -2), room('b', -1, 2, 2), room('c', 1, 2, 2)], openings: [] }
  const wall = wallTextureUV(new THREE.BoxGeometry(4,3,.2).translate(2,1.5,0))
  const grouped = finishGeometry(wall, home, { wall: { start: [-2,0], end: [2,0], thickness: .2 } })
  const area = (geometry, material, normal) => {
    let sum = 0
    const p = geometry.attributes.position, n = geometry.attributes.normal
    for (const group of geometry.groups) for (let i = group.start; i < group.start + group.count; i += 3) {
      if (material !== undefined && group.materialIndex !== material || normal && !normal(n, i)) continue
      const a = new THREE.Vector3().fromBufferAttribute(p,i), b = new THREE.Vector3().fromBufferAttribute(p,i+1), c = new THREE.Vector3().fromBufferAttribute(p,i+2)
      sum += b.sub(a).cross(c.sub(a)).length() / 2
    }
    return sum
  }
  assert.ok(Math.abs(area(grouped, 1) - 12) < 1e-5, 'one side belongs to a')
  assert.ok(Math.abs(area(grouped, 2) - 6) < 1e-5 && Math.abs(area(grouped, 3) - 6) < 1e-5, 'other side splits between b/c')
  assert.ok(Math.abs(area(grouped) - (24 + 2 * .2 * 7)) < 1e-5, 'wall surface coverage preserved')
  const floor = wallTextureUV(new THREE.BoxGeometry(6,.15,10).translate(0,-.075,0))
  const f = finishGeometry(floor, home, { floor: true })
  assert.ok(Math.abs(area(f, undefined, (n,i) => n.getY(i) > .99) - 60) < 1e-5, 'floor stays whole')
  assert.ok(Math.abs(area(f, 1) - 16) < 1e-5 && Math.abs(area(f, 2) - 8) < 1e-5)
  for (let i = 0; i < f.attributes.position.count; i++) if (f.attributes.normal.getY(i) > .99) {
    assert.ok(Math.abs(f.attributes.uv.getX(i) - f.attributes.position.getX(i)) < 1e-6)
    assert.ok(Math.abs(f.attributes.uv.getY(i) - f.attributes.position.getZ(i)) < 1e-6)
  }
  for (const angle of [Math.PI / 4, Math.PI / 2]) {
    const rotate = ([x,z]) => [x*Math.cos(angle)-z*Math.sin(angle), x*Math.sin(angle)+z*Math.cos(angle)]
    const architecture = { spaces: home.rooms.map(r => ({ id:r.id,kind:'room',levelId:'L',polygon:[[-r.rect.w/2+r.rect.x,r.rect.z-2],[r.rect.w/2+r.rect.x,r.rect.z-2],[r.rect.w/2+r.rect.x,r.rect.z+2],[-r.rect.w/2+r.rect.x,r.rect.z+2]].map(rotate) })) }
    const diagonal = finishGeometry(wall, { ...home, architecture }, { levelId:'L',wall:{ start:rotate([-2,0]),end:rotate([2,0]),thickness:.2 } })
    assert.ok(Math.abs(area(diagonal, 1) - 12) < 1e-5)
    assert.ok(Math.abs(area(diagonal, 2) - 6) < 1e-5)
    diagonal.dispose()
  }
  const partition = finishGeometry(wall, home, { partitionRoom:'a' })
  assert.ok(Math.abs(area(partition,1)-24)<1e-5, 'partition uses room finish on both sides')
  const internal = finishGeometry(wall, { rooms:[room('inside',0,0,6,6)],openings:[] }, { wall:{start:[-2,0],end:[2,0],thickness:.2} })
  assert.ok(Math.abs(area(internal,1)-24)<1e-5, 'traced partition inside a room uses both sides')
  internal.dispose()
  store.setState({ home, furniture: [], activeRoomId:'a',roomFinishes:{} })
  const s = () => store.getState()
  s().setRoomFinish('a', { wallColor:'#ff0000',floorTexture:null })
  s().setRoomFinish('b', { floorColor:'#00ff00' })
  const snapshot = structuredClone(s().roomFinishes)
  s().setStructure({ wallColor:'#0000ff' }); assert.deepEqual(s().roomFinishes,snapshot)
  s().resetRoomFinish('a','wall'); assert.equal(s().roomFinishes.a.wallColor,undefined)
  s().undo(); assert.deepEqual(s().roomFinishes,snapshot)
  s().redo(); assert.equal(s().roomFinishes.a.wallColor,undefined)
  s().removeRoom('b'); assert.equal(s().roomFinishes.b,undefined)
  s().undo(); assert.equal(s().roomFinishes.b.floorColor,'#00ff00')
  assert.equal(JSON.parse(memory.get('openhome3d')).state.roomFinishes.b.floorColor,'#00ff00')
  const layout = s().exportProject(); assert.equal(JSON.parse(layout).roomFinishes.a.floorTexture,undefined)
  assert.equal(s().importProject(layout),null); assert.equal(s().roomFinishes.b.floorColor,'#00ff00')
  const before = s().exportProject()
  const invalid = JSON.parse(layout); invalid.roomFinishes.a.wallColor='invalid'
  assert.ok(s().importProject(JSON.stringify(invalid))); assert.equal(s().exportProject(),before)
  assert.throws(() => validateRoomFinishes({ missing: { wallColor:'#ff0000' } },home))
  s().importHome(home, undefined); assert.deepEqual(s().roomFinishes,{})
  s().undo(); assert.equal(s().roomFinishes.b.floorColor,'#00ff00')
  const ceiling = { key:'wall-texture:ceiling-test',widthM:2 }
  s().setCeilingTexture(ceiling)
  s().setRoomFinish('a',{ceilingTexture:null})
  s().resetRoomFinish('a','ceiling'); assert.equal(s().roomFinishes.a?.ceilingTexture,undefined)
  s().undo(); assert.equal(s().roomFinishes.a.ceilingTexture,null)
  s().redo(); s().setRoomFinish('a',{ceilingTexture:ceiling})
  assert.deepEqual(JSON.parse(memory.get('openhome3d')).state.ceilingTexture,ceiling)
  assert.throws(()=>validateRoomFinishes({a:{ceilingTexture:{...ceiling,widthM:0}}},home))
  s().setCeilingTexture({...ceiling,widthM:0}); assert.deepEqual(s().ceilingTexture,ceiling)
  const ceilingLayout=s().exportProject()
  assert.equal(JSON.parse(ceilingLayout).roomFinishes.a.ceilingTexture,undefined)
  assert.equal(JSON.parse(ceilingLayout).ceilingTexture,undefined)
  assert.equal(s().importProject(ceilingLayout),null); assert.equal(s().ceilingTexture,null)
  s().undo(); assert.deepEqual(s().ceilingTexture,ceiling)
  wall.dispose(); grouped.dispose(); floor.dispose(); f.dispose(); partition.dispose()
  console.log('Room finishes: wall sides, shared spans, diagonal walls, partitions, floor coverage/UVs, inheritance, undo, removal, layout and invalid data passed')
} finally { await vite.close() }
