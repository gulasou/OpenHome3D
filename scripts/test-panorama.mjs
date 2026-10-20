import assert from 'node:assert/strict'
import { createServer } from 'vite'
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false }, appType: 'custom' })
try {
  const { tourRooms, viewpointFits, suggestViewpoint, validateTour, tourBlob, readTour, TOUR_LIMIT } = await vite.ssrLoadModule('/src/lib/panorama.ts')
  const { getModel, defaultParams } = await vite.ssrLoadModule('/src/models/registry.ts')
  const home = { rooms: [{ id: 'r', name: 'Room', type: 'living', rect: { x: 0, z: 0, w: 6, d: 6 }, partitionHeight: 0 }], openings: [] }
  const room = tourRooms(home, 3)[0]
  assert.deepEqual(suggestViewpoint(home, [], room), [0, 0])
  assert.equal(viewpointFits(home, [], room, [2.9, 0]), false)
  assert.equal(viewpointFits(home, [], room, [NaN, 0]), false)
  assert.equal(viewpointFits(home, [], { ...room, height: 1.7 }, [0, 0]), false)
  const chair = { id: 'f', roomId: 'r', modelId: 'builtin:chair', position: [0, 0], rotationY: Math.PI / 4, scale: 1, params: defaultParams(getModel('builtin:chair')) }
  assert.equal(viewpointFits(home, [chair], room, [0, 0]), false)
  assert.ok(viewpointFits(home, [chair], room, suggestViewpoint(home, [chair], room)))
  const plan = { levels: [{ id: 'L', name: '一层', height: 3 }, { id: 'U', name: '二层', height: 3 }],
    spaces: [{ id: 'r', kind: 'room', levelId: 'L', polygon: [[-3, -3], [3, -3], [3, 0], [0, 0], [0, 3], [-3, 3]] },
      { id: 'void', kind: 'void', levelId: 'L', polygon: [[-2,-2],[-1,-2],[-1,-1],[-2,-1]] }], walls: [], openings: [] }
  const precise = { ...home, architecture: plan }, preciseRoom = tourRooms(precise, 3)[0]
  assert.equal(viewpointFits(precise, [], preciseRoom, [1, 1]), false)
  assert.equal(viewpointFits(precise, [], preciseRoom, [-1.5, -1.5]), false)
  assert.ok(suggestViewpoint(precise, [], preciseRoom))
  const jpeg = 'data:image/jpeg;base64,' + Buffer.from([255,216,255,192,0,11,8,4,0,8,0,1,1,17,0,255,217]).toString('base64')
  const node = { id: 'a', name: '客厅', levelId: 'L', levelName: '一层', position: [0,1.6,0], image: jpeg, hotspots: [{ id: 'h', target: 'b', yaw: 0, pitch: 0 }] }
  const tour = { format: 'home3d-tour', version: 1, nodes: [node, { ...node, id: 'b', hotspots: [] }] }
  assert.deepEqual(validateTour(JSON.parse(await tourBlob(tour).text())), tour)
  for (const mutate of [t => t.version = 2, t => t.nodes[1].id = 'a', t => t.nodes[0].position[0] = Infinity,
    t => t.nodes[0].image = 'https://example.com/image.jpg', t => t.nodes[0].hotspots[0].target = 'missing',
    t => t.nodes[0].hotspots[0].pitch = 2, t => t.nodes[0].hotspots.push(t.nodes[0].hotspots[0]),
    t => t.nodes[0].image = 'data:image/jpeg;base64,' + Buffer.from([255,216,255,192,0,11,8,4,0,4,0,1,1,17,0,255,217]).toString('base64')]) {
    const invalid = structuredClone(tour); mutate(invalid); assert.throws(() => validateTour(invalid))
  }
  await assert.rejects(() => readTour({ size: TOUR_LIMIT + 1, text: () => { throw new Error('must not read') } }), /100 MB/)
  console.log('Panorama: viewpoint, obstacles, geometry, version, IDs, links, JPEG dimensions, file size and round trip passed')
} finally { await vite.close() }
