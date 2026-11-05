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
    return { ...opening, offset: (from + to) / 2, width: to - from }
  })
  return { ...plan, openings, warnings }
}
