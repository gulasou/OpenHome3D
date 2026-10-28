import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'vite'
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false }, appType: 'custom' })
try {
  const { createWalkMap } = await vite.ssrLoadModule('/src/lib/walkthrough.ts')
  const { planJsonToHome } = await vite.ssrLoadModule('/src/gen/importPlan.ts')
  const room = (id, x) => ({ id, name: id, type: 'living', rect: { x, z: 0, w: 4, d: 4 }, partitionHeight: 0, salt: 0 })
  const home = { rooms: [room('a', -2), room('b', 2)], openings: [{ id: 'door', a: 'a', b: 'b', side: 'e', kind: 'door', width: 1, offset: 3 }] }
  let map = createWalkMap(home, [], 3, 'base')
  const from = [-2, -1], to = [2, -1]
  const validPath = (map, path) => { assert.ok(path); path.slice(1).forEach((p, i) => assert.ok(map.clear(path[i], p), 'point-camera route stays outside solid geometry')) }
  assert.equal(map.clear(from, to), false, 'wall blocks straight line')
  validPath(map, map.path(from, to))
  assert.equal(map.fits([0, -1]), false)
  assert.equal(map.fits([0, 1]), true, 'doorway usable')
  assert.equal(map.fits([4, 0]), false, 'exterior edge')
  assert.equal(map.fits([NaN, 0]), false)
  assert.equal(createWalkMap({ ...home, openings: [] }, [], 3, 'base').path(from, to), null)
  assert.equal(createWalkMap({ ...home, openings: [{ ...home.openings[0], kind: 'window' }] }, [], 3, 'base').path(from, to), null, 'windows not doors')
  validPath(map, map.path([-2, .7], [-.061, .7]))
  assert.ok(map.fits([-.061, 0]), 'camera may approach within 1 mm of the wall')
  const tinyDoor = createWalkMap({ ...home, openings: [{ ...home.openings[0], width: .3 }] }, [], 3, 'base')
  validPath(tinyDoor, tinyDoor.path(from, to))
  assert.equal(map.clear([-.061, 0], [.061, 0]), false, 'zero radius must not allow crossing a solid wall')
  const narrowDoor = { ...home, openings: [{ ...home.openings[0], width: .45, offset: 2 }] }
  const narrowMap = createWalkMap(narrowDoor, [], 3, 'base')
  assert.ok(narrowMap.fits([0, 0]), 'door has enough body clearance')
  validPath(narrowMap, narrowMap.path(from, to))
  validPath(narrowMap, narrowMap.path([0, 0], to))
  const openMap = createWalkMap({ ...narrowDoor, openings: [{ ...narrowDoor.openings[0], kind: 'open', fullHeight: true }] }, [], 3, 'base')
  validPath(openMap, openMap.path(from, to))
  const blockedDoor = createWalkMap(narrowDoor, [{ id: 'block', roomId: 'a', modelId: 'builtin:sofa', position: [2,0], rotationY: 0, scale: 1, params: { Width: 1, Depth: 1 } }], 3, 'base')
  assert.equal(blockedDoor.path(from, to), null, 'door connections must not bypass furniture')
  const furniture = [{ id: 'sofa', roomId: 'a', modelId: 'builtin:sofa', position: [0, 0], rotationY: Math.PI / 5, scale: 1, params: { Width: 1.4, Depth: .8 } }]
  map = createWalkMap(home, furniture, 3, 'base')
  assert.equal(map.fits([-2, 0]), false)
  validPath(map, map.path([-3.3, 0], [-.6, 0]))
  assert.ok(map.start('a')); assert.ok(map.fits(map.start('a')))
  const plan = { source: { scale: .01 }, levels: [{ id: 'L', name: 'L', height: 3 }], spaces: [
    { id: 'a', name: 'a', type: 'living', kind: 'room', levelId: 'L', polygon: [[-4,-2],[-.1,-2],[-.1,2],[-4,2]] },
    { id: 'b', name: 'b', type: 'living', kind: 'room', levelId: 'L', polygon: [[.1,-2],[4,-2],[4,2],[.1,2]] },
    { id: 'void', kind: 'void', levelId: 'L', polygon: [[2,0],[3,0],[3,1],[2,1]] },
  ], walls: [{ id: 'wall', levelId: 'L', start: [0,-2], end: [0,2], thickness: .2, height: 3, kind: 'interior' }],
    openings: [{ id: 'door', wallId: 'wall', offset: 3, width: 1, height: 2.1, sill: 0, kind: 'door', operation: 'hinged' }] }
  const precise = { ...home, architecture: plan }
  map = createWalkMap(precise, [], 3, 'L')
  validPath(map, map.path(from, to))
  assert.equal(map.fits([2.5,.5]), false, 'void excluded')
  const doorwayGap = gap => ({ ...precise, architecture: { ...plan,
    spaces: plan.spaces.map(s => s.id === 'b' ? { ...s, polygon: s.polygon.map(([x,z]) => [x === .1 ? x + gap : x,z]) } : s),
  } })
  const smallGap = createWalkMap(doorwayGap(.0064365), [], 3, 'L')
  validPath(smallGap, smallGap.path(from, to))
  validPath(smallGap, smallGap.path(to, from))
  const voidGap = doorwayGap(.0064365)
  voidGap.architecture.spaces = [...voidGap.architecture.spaces, { id:'threshold-void', kind:'void', levelId:'L', polygon:[[.1,-2],[.1064365,-2],[.1064365,2],[.1,2]] }]
  assert.equal(createWalkMap(voidGap, [], 3, 'L').path(from,to),null,'explicit void remains blocked at the doorway')
  assert.equal(createWalkMap(doorwayGap(.08), [], 3, 'L').path(from,to),null,'large missing floor must not be bridged')
  for (const angle of [0, Math.PI / 4]) {
    const rotate = ([x,z]) => [x*Math.cos(angle)-z*Math.sin(angle),x*Math.sin(angle)+z*Math.cos(angle)]
    const patched = doorwayGap(.12)
    patched.architecture = { ...patched.architecture,
      levels: [{ ...plan.levels[0], floorRepair: true }],
      spaces: patched.architecture.spaces.map(s => ({ ...s, polygon: s.polygon.map(rotate) })),
      walls: plan.walls.map(w => ({ ...w, start: rotate(w.start), end: rotate(w.end) })),
    }
    const fixed = createWalkMap(patched, [], 3, 'L')
    assert.ok(fixed.fits(rotate([.16,1])), 'manually repaired floor accepts clicked destinations')
    validPath(fixed, fixed.path(rotate(from), rotate([.16,1])))
    validPath(fixed, fixed.path(rotate(from), rotate(to)))
    assert.equal(fixed.fits(rotate([0,0])), false, 'repair does not bypass a solid wall')
    assert.equal(fixed.fits(rotate([2.5,.5])), false, 'repair does not bypass a void')
    const undone = { ...patched, architecture: { ...patched.architecture, levels: plan.levels } }
    assert.equal(createWalkMap(undone, [], 3, 'L').fits(rotate([.16,1])), false, 'undo removes the repaired navigation floor')
  }
  const enclosed = doorwayGap(.8), outline = [[-4,-2],[4,-2],[4,2],[-4,2]]
  enclosed.architecture.walls = [...plan.walls, ...outline.map((start,i) => ({ ...plan.walls[0], id:`outer-${i}`, start, end:outline[(i+1)%4], kind:'exterior' }))]
  const filled = createWalkMap(enclosed, [], 3, 'L')
  assert.ok(filled.fits([.5,1]), 'automatically filled interior is walkable as well')
  validPath(filled, filled.path(from, [.5,1]))
  assert.equal(filled.fits([4.2,0]), false, 'outside the exterior floor remains blocked')
  for (const angle of [0, .4, Math.PI / 2]) {
    const rotate = ([x,z]) => [x*Math.cos(angle)-z*Math.sin(angle),x*Math.sin(angle)+z*Math.cos(angle)]
    const rotated = { ...precise, architecture: { ...plan,
      spaces: plan.spaces.map(s => ({ ...s, polygon: s.polygon.map(rotate) })),
      walls: plan.walls.map(w => ({ ...w, start: rotate(w.start), end: rotate(w.end) })),
      openings: [{ ...plan.openings[0], width: .45, offset: 2 }],
    } }
    const narrow = createWalkMap(rotated, [], 3, 'L')
    validPath(narrow, narrow.path(rotate(from), rotate(to)))
  }
  for (const patch of [{ kind: 'window' }, { sill: .5 }, { height: 1.6 }]) {
    const blocked = { ...precise, architecture: { ...plan, openings: [{ ...plan.openings[0], ...patch }] } }
    assert.equal(createWalkMap(blocked, [], 3, 'L').path(from, to), null)
  }
  const fixture = JSON.parse(await readFile(new URL('./fixtures/plan-precision.json', import.meta.url), 'utf8'))
  const { home: actual } = planJsonToHome(fixture)
  const started = performance.now()
  const actualMap = createWalkMap(actual, [], 3, actual.architecture.levels[0].id)
  assert.ok(actualMap.rooms.some(r => actualMap.start(r.room.id)))
  console.log(`Walkthrough: walls, doors, windows, narrow passages, furniture, voids, continuous path and precision fixture passed (${Math.round(performance.now()-started)} ms fixture map)`)
} finally { await vite.close() }
