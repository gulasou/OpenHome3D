import assert from 'node:assert/strict'
import { createServer } from 'vite'
import * as THREE from 'three'

const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true }, appType: 'custom' })
try {
  const { wallTextureUV } = await vite.ssrLoadModule('/src/three/wallTextureUV.ts')
  const { validWallTexture, validTextureWidth } = await vite.ssrLoadModule('/src/lib/wallTexture.ts')
  for (const width of [.1, 1, 5]) assert.equal(validTextureWidth(width), true)
  for (const width of [0, -.1, 5.1, NaN, Infinity, '1']) assert.equal(validTextureWidth(width), false)
  assert.equal(validWallTexture({ key: 'wall-texture:test-123', widthM: 1 }), true)
  for (const value of [null, {}, { key: 'plan:image', widthM: 1 }, { key: 'https://remote/image.jpg', widthM: 1 }]) assert.equal(validWallTexture(value), false)
  const box = wallTextureUV(new THREE.BoxGeometry(2, 3, .2), [4, 1.5, 0])
  const p = box.getAttribute('position'), n = box.getAttribute('normal'), uv = box.getAttribute('uv')
  for (let i = 0; i < p.count; i++) {
    if (Math.abs(n.getZ(i)) > .9) {
      assert.ok(Math.abs(uv.getX(i) - (p.getX(i) + 4) * Math.sign(n.getZ(i))) < 1e-6)
      assert.ok(Math.abs(uv.getY(i) - (p.getY(i) + 1.5)) < 1e-6)
    }
  }
  // Door-separated wall pieces and a lower top cut keep the same absolute metre coordinates.
  for (const [x, y, h] of [[1, 1.5, 3], [3, 2.5, 1], [5, .6, 1.2]]) {
    const piece = new THREE.BoxGeometry(2, h, .2).translate(x, y, 0)
    wallTextureUV(piece)
    const pp = piece.getAttribute('position'), nn = piece.getAttribute('normal'), vv = piece.getAttribute('uv')
    for (let i = 0; i < pp.count; i++) if (nn.getZ(i) > .9) {
      assert.equal(vv.getX(i), pp.getX(i)); assert.equal(vv.getY(i), pp.getY(i))
    }
    piece.dispose()
  }
  box.dispose()
  console.log('Wall texture: metre UVs, direction, split walls, cut heights and reference/scale validation passed')
} finally { await vite.close() }
