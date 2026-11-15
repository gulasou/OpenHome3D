import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calibratedPlan, measuredOpenings, normalizeDoorSwings } from './plan-opening-evidence.mjs'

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
test('scale is reconciled only from agreeing dimension chains', () => {
  const withDimensions = (scale, dimensions) => ({ ...trace([0, 0], [100, 0], [[20, 0], [100, 0]]), source: { scale }, dimensions })
  const used = (meters, span = 800) => ({ label: String(meters), axis: 'x', from: 0, to: span, meters, status: 'used' })
  const corrected = calibratedPlan(withDimensions(.01, [used(7.2), used(9, 1000), used(5.4, 600)]))
  assert.ok(Math.abs(corrected.source.scale - .009) < 1e-12)
  assert.match(corrected.warnings.join(' '), /比例按 3 条一致尺寸标注/)
  assert.equal(calibratedPlan(withDimensions(.01, [used(7.2), { ...used(9), meters: 9.9 }])).source.scale, .01, 'conflicting annotations never rescale the trace')
  assert.equal(calibratedPlan(withDimensions(.01, [used(7.2)])).source.scale, .01, 'one annotation is not enough')
  assert.equal(calibratedPlan(withDimensions(.01, [used(14), used(14, 900)])).source.scale, .01, 'large scale jumps stay with the drawn evidence')
})
test('door widths outside plausible ranges are flagged for review', () => {
  const withScale = (start, end, jambs, operation = 'hinged') => ({
    ...trace(start, end, jambs), source: { scale: .01 },
    openings: [{ ...trace(start, end, jambs).openings[0], operation }],
  })
  assert.match(measuredOpenings(withScale([0, 0], [300, 0], [[20, 0], [50, 0]])).warnings.join(' '), /门宽约 0\.30 m/)
  assert.equal(measuredOpenings(withScale([0, 0], [300, 0], [[20, 0], [120, 0]])).warnings.some(w => w.includes('门宽')), false)
  assert.match(measuredOpenings(withScale([0, 0], [300, 0], [[20, 0], [70, 0]], 'sliding')).warnings.join(' '), /推拉门常见/)
})
test('bedroom/bathroom door swing opens into the room, not the hall', () => {
  const plan = (plusType, minusType, swing) => ({
    walls: [{ id: 'w', start: [0, 0], end: [100, 0], thickness: 10 }],
    spaces: [
      { id: 'plus', name: '卧室', type: plusType, kind: 'room', polygon: [[0, 0], [100, 0], [100, 100], [0, 100]] },
      { id: 'minus', name: '客厅', type: minusType, kind: 'room', polygon: [[0, -100], [100, -100], [100, 0], [0, 0]] },
    ],
    openings: [{ id: 'd', wallId: 'w', kind: 'door', offset: 50, width: 30, operation: 'hinged', hinge: 'start', swing }],
    warnings: [],
  })
  const flipped = normalizeDoorSwings(plan('bedroom', 'living', -1))
  assert.equal(flipped.openings[0].swing, 1, 'bedroom on the +normal side opens inward')
  assert.match(flipped.warnings.join(' '), /门扇开向已按房间侧校正/)
  assert.equal(normalizeDoorSwings(plan('bedroom', 'living', 1)).openings[0].swing, 1, 'already correct')
  assert.equal(normalizeDoorSwings(plan('living', 'bathroom', 1)).openings[0].swing, -1, 'bathroom on the -normal side')
  const bothPrivate = normalizeDoorSwings(plan('bedroom', 'bedroom', -1))
  assert.equal(bothPrivate.openings[0].swing, -1, 'two private rooms stay untouched')
  assert.match(bothPrivate.warnings.join(' '), /请核对宿主墙/)
  assert.equal(normalizeDoorSwings(plan('bedroom', 'living', -1)).openings[0].hinge, 'start', 'the hinge is not invented')
  const exterior = plan('bedroom', 'living', -1); exterior.spaces.pop()
  assert.equal(normalizeDoorSwings(exterior).openings[0].swing, -1, 'no room on the other side stays untouched')
})


