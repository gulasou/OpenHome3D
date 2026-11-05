import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measuredOpenings } from './plan-opening-evidence.mjs'

const trace = (start, end, jambs) => ({
  walls: [{ id: 'wall', start, end, thickness: 10 }], warnings: [],
  openings: [{ id: 'door', wallId: 'wall', kind: 'door', jambs, hinge: 'start', swing: 1 }],
})
test('jamb measurements preserve door host, direction and original evidence', () => {
  for (const [start, end, jambs, offset, width] of [
    [[0, 0], [100, 0], [[20, 0], [50, 0]], 35, 30],
    [[100, 0], [0, 0], [[20, 0], [50, 0]], 65, 30],
    [[0, 0], [0, 100], [[0, 75], [0, 45]], 60, 30],
    [[0, 0], [60, 80], [[12, 16], [30, 40]], 35, 30],
    [[0, 0], [100, 0], [[20, 5], [50, 5]], 35, 30],
  ]) {
    const raw = trace(start, end, jambs), before = structuredClone(raw)
    const result = measuredOpenings(raw).openings[0]
    assert.equal(result.offset, offset); assert.equal(result.width, width)
    assert.equal(result.wallId, 'wall'); assert.equal(result.hinge, 'start'); assert.equal(result.swing, 1)
    assert.equal(result.jambs, undefined); assert.deepEqual(raw, before)
  }
})
test('wrong wall, off-wall jambs, empty gaps and wall overrun are rejected', () => {
  for (const raw of [trace([0, 0], [100, 0], [[20, 30], [50, 30]]),
    trace([0, 0], [100, 0], [[20, 0], [20, 0]]), trace([0, 0], [100, 0], [[90, 0], [120, 0]]),
    trace([0, 0], [0, 0], [[0, 0], [20, 0]]), { ...trace([0, 0], [100, 0], [[20, 0], [50, 0]]), walls: [] }]) {
    assert.throws(() => measuredOpenings(raw), /门洞端点/)
  }
})
test('bounded raster endpoint clipping is reported', () => {
  const result = measuredOpenings(trace([0, 0], [100, 0], [[-1, 0], [30, 0]]))
  assert.equal(result.openings[0].offset, 15); assert.equal(result.openings[0].width, 30)
  assert.equal(result.warnings.length, 1)
})
