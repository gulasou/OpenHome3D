const PRIVATE_ROOMS = new Set(['bedroom', 'bathroom'])

/** Ray-casting containment for the recognition-side swing check (pixel coordinates). */
function contains(polygon, [x, y]) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j]
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
function spaceAt(plan, point) {
  return plan.spaces.find(space => space.kind !== 'void' && space.kind !== 'stair' && contains(space.polygon, point))
}

/**
 * A hinged bedroom/bathroom door normally opens into its room; a leaf read as
 * the corridor side ends up in the hall. Only flip a clear private-vs-
 * circulation pair, and keep entries/ensuites/ambiguous probes untouched.
 */
export function normalizeDoorSwings(plan) {
  const warnings = [...plan.warnings]
  const openings = plan.openings.map(opening => {
    if (opening.kind !== 'door' || opening.operation !== 'hinged') return opening
    const wall = plan.walls.find(value => value.id === opening.wallId)
    if (!wall || !Number.isFinite(opening.offset) || !(opening.width > 0)) return opening
    const dx = wall.end[0] - wall.start[0], dy = wall.end[1] - wall.start[1], length = Math.hypot(dx, dy)
    if (!(length > 0)) return opening
    const ux = dx / length, uy = dy / length
    const center = [wall.start[0] + ux * opening.offset, wall.start[1] + uy * opening.offset]
    const probe = wall.thickness / 2 + Math.max(1, wall.thickness * .1)
    // Wall-local +z (and therefore swing=1) points to [-uy, ux]; swing=-1 is the opposite side.
    const plus = spaceAt(plan, [center[0] - uy * probe, center[1] + ux * probe])
    const minus = spaceAt(plan, [center[0] + uy * probe, center[1] - ux * probe])
    const plusPrivate = !!plus && PRIVATE_ROOMS.has(plus.type)
    const minusPrivate = !!minus && PRIVATE_ROOMS.has(minus.type)
    if (!plus || !minus) return opening
    if (plusPrivate && minusPrivate) {
      warnings.push(`${opening.id}：门两侧都是卧室/卫生间，请核对宿主墙是否误取了门扇方向 / door connects two private rooms; check host wall`)
      return opening
    }
    if (plusPrivate === minusPrivate) return opening
    const desired = plusPrivate ? 1 : -1
    if (opening.swing === desired) return opening
    warnings.push(`${opening.id}：门扇开向已按房间侧校正（${(plusPrivate ? plus : minus).name}）/ door swing corrected`)
    return { ...opening, swing: desired }
  })
  return { ...plan, openings, warnings }
}

/**
 * Reconcile source.scale with dimension chains only when at least two used
 * annotations agree within 4%. This corrects a systematically mis-picked scale
 * (and therefore every door/wall length) without overriding conflicting evidence.
 */
export function calibratedPlan(plan) {
  const source = plan.source
  if (!source || !Number.isFinite(source.scale) || source.scale <= 0) return plan
  const spans = (plan.dimensions ?? []).filter(d => d.status === 'used'
    && Number.isFinite(d.meters) && d.meters > 0 && Number.isFinite(d.from) && Number.isFinite(d.to)
    && Math.abs(d.to - d.from) >= 20)
    .map(d => d.meters / Math.abs(d.to - d.from))
    .filter(value => Number.isFinite(value) && value > 0 && value < 1)
  if (spans.length < 2) return plan
  const sorted = [...spans].sort((a, b) => a - b)
  const median = sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
  if ((sorted[sorted.length - 1] - sorted[0]) / median > .04) return plan
  const change = (median - source.scale) / source.scale
  if (Math.abs(change) < .02 || Math.abs(change) > .2) return plan
  return {
    ...plan,
    source: { ...source, scale: median },
    warnings: [...(plan.warnings ?? []),
      `比例按 ${spans.length} 条一致尺寸标注的中位数校正 ${(change * 100).toFixed(1)}%（${source.scale.toFixed(4)} → ${median.toFixed(4)} m/px）/ scale reconciled from dimensions`],
  }
}

/** Convert measured jambs to the existing wire format without changing the model's response. */
export function measuredOpenings(plan) {
  const walls = new Map(plan.walls.map(wall => [wall.id, wall]))
  const warnings = [...plan.warnings]
  const openings = plan.openings.map(({ jambs, ...opening }) => {
    const wall = walls.get(opening.wallId)
    const invalid = () => new Error(`门窗 ${opening.id} 的门洞端点与所属墙不一致，请重新识别或核对原图`)
    if (!wall) throw invalid()
    const dx = wall.end[0] - wall.start[0], dy = wall.end[1] - wall.start[1], length = Math.hypot(dx, dy)
    if (length <= 0 || !Number.isFinite(length) || wall.thickness <= 0) throw invalid()
    const distances = jambs.map(([x, y]) => {
      const px = x - wall.start[0], py = y - wall.start[1]
      if (Math.abs(px * dy - py * dx) / length > wall.thickness / 2 + 2) throw invalid()
      return (px * dx + py * dy) / length
    }).sort((a, b) => a - b)
    const [lo, hi] = distances
    if (lo < -2 || hi > length + 2 || hi <= lo) throw invalid()
    const from = Math.max(0, lo), to = Math.min(length, hi)
    if (to <= from) throw invalid()
    if (from !== lo || to !== hi) warnings.push(`${opening.id}：门洞端点按所属墙裁去不超过 2 像素，请核对`)
    const scale = Number(plan.source?.scale)
    if (opening.kind === 'door' && opening.operation !== 'open' && Number.isFinite(scale) && scale > 0) {
      const metres = (to - from) * scale
      const sliding = opening.operation === 'sliding'
      const [min, max] = sliding ? [1.2, 3] : [.5, 1.3]
      if (metres < min || metres > max) warnings.push(`${opening.id}：门宽约 ${metres.toFixed(2)} m，${sliding ? '推拉门' : '平开门'}常见 ${min}–${max} m；请核对门洞端点与比例 / check door jambs and scale`)
    }
    return { ...opening, offset: (from + to) / 2, width: to - from }
  })
  return { ...plan, openings, warnings }
}

