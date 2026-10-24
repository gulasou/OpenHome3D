import type { HomeDef } from '../state/home'
import type { PlanPoint } from '../state/architecture'
import { footprintOf, getModel, type FurnitureInstance } from '../models/registry'
import { blocksEye, furnitureSize } from '../gen/wallMount'
import { clipPolygonHalfPlane, floorPieces, footprintPolygon, pointInPolygon, polygonBoundarySegments, splitWallSolid, wallFootprint, wallLength } from '../gen/architectureGeometry'
import { clampedDoorways, deriveWalls, WALL_T } from '../gen/walls'
import { tourRooms } from './panorama'

// Point camera: retain only numerical tolerance, without a body-sized collision margin.
const EPS = 1e-7
// shortcut: narrow gaps between furniture still use this grid; door centers are connected explicitly.
const STEP = .15
const distance = (a: PlanPoint, b: PlanPoint) => Math.hypot(a[0] - b[0], a[1] - b[1])
function edgeDistance(p: PlanPoint, a: PlanPoint, b: PlanPoint) {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz)
}
function segmentDistance(a: PlanPoint, b: PlanPoint, c: PlanPoint, d: PlanPoint) {
  const cross = (p: PlanPoint, q: PlanPoint, r: PlanPoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0
  return Math.min(edgeDistance(a, c, d), edgeDistance(b, c, d), edgeDistance(c, a, b), edgeDistance(d, a, b))
}

/** Navigation uses the rendered wall gaps, with door leaves temporarily open. */
export function createWalkMap(home: HomeDef, furniture: FurnitureInstance[], wallHeight: number, levelId: string) {
  const rooms = tourRooms(home, wallHeight).filter(r => r.levelId === levelId && r.height >= 1.8)
  const floors = rooms.map(r => r.polygon), obstacles: PlanPoint[][] = []
  const doors: { point: PlanPoint; reach: number }[] = []
  const plan = home.architecture
  if (plan) {
    const walls = plan.walls.filter(w => w.levelId === levelId && wallLength(w) > 1e-7)
    for (const wall of walls) {
      const length = wallLength(wall), ux = (wall.end[0] - wall.start[0]) / length, uz = (wall.end[1] - wall.start[1]) / length
      const footprint = wallFootprint(wall, walls)
      floors.push(footprint)
      const local = footprint.map(([x, z]): PlanPoint => [(x - wall.start[0]) * ux + (z - wall.start[1]) * uz, -(x - wall.start[0]) * uz + (z - wall.start[1]) * ux])
      // Windows and raised/low openings never become walkable doorways.
      const openings = plan.openings.filter(o => o.wallId === wall.id && o.kind !== 'window' && o.sill <= .01 && o.height >= 1.8)
      for (const opening of openings) {
        const point: PlanPoint = [wall.start[0] + opening.offset * ux, wall.start[1] + opening.offset * uz]
        doors.push({ point, reach: wall.thickness / 2 + STEP * 2 })
        // Recognized room inner faces can miss the wall face by a few millimeters.
        const reach = wall.thickness / 2 + .02
        if ([-1, 1].every(sign => rooms.some(r => pointInPolygon([point[0] - uz * reach * sign, point[1] + ux * reach * sign], r.polygon)))) {
          floors.push(footprintPolygon(point, opening.width, reach * 2, Math.atan2(-uz, ux)))
        }
      }
      for (const solid of splitWallSolid(wall, openings).filter(s => s.bottom < 1.8 && s.top > .01)) {
        let polygon = local
        if (solid.from > 1e-7) polygon = clipPolygonHalfPlane(polygon, [solid.from, 1], [solid.from, 0])
        if (solid.to < length - 1e-7) polygon = clipPolygonHalfPlane(polygon, [solid.to, 0], [solid.to, 1])
        obstacles.push(polygon.map(([u, v]) => [wall.start[0] + u * ux - v * uz, wall.start[1] + u * uz + v * ux]))
      }
    }
    obstacles.push(...plan.spaces.filter(s => s.levelId === levelId && s.kind !== 'room').map(s => s.polygon))
  } else {
    for (const wall of deriveWalls(home, wallHeight)) {
      const length = distance(wall.from, wall.to), yaw = wall.axis === 'x' ? 0 : -Math.PI / 2
      let from = 0
      const solid = (to: number) => {
        if (to > from) obstacles.push(footprintPolygon([
          wall.from[0] + (wall.to[0] - wall.from[0]) * (from + to) / (2 * length),
          wall.from[1] + (wall.to[1] - wall.from[1]) * (from + to) / (2 * length),
        ], to - from, WALL_T, yaw))
      }
      for (const gap of clampedDoorways(wall, length)) {
        solid(gap.dl); from = gap.dr
        const t = (gap.dl + gap.dr) / (2 * length)
        doors.push({ point: [wall.from[0] + (wall.to[0] - wall.from[0]) * t, wall.from[1] + (wall.to[1] - wall.from[1]) * t], reach: WALL_T / 2 + STEP * 2 })
      }
      solid(length)
    }
    for (const opening of home.openings.filter(o => o.fullHeight && o.b !== 'exterior')) {
      const room = home.rooms.find(r => r.id === opening.a)
      if (!room) continue
      const r = room.rect, horizontal = opening.side === 'n' || opening.side === 's'
      doors.push({ point: horizontal
        ? [r.x - r.w / 2 + opening.offset, r.z + (opening.side === 'n' ? -r.d : r.d) / 2]
        : [r.x + (opening.side === 'w' ? -r.w : r.w) / 2, r.z - r.d / 2 + opening.offset], reach: WALL_T / 2 + STEP * 2 })
    }
    for (const { room } of rooms) if (room.partitionHeight > 0) {
      const r = room.rect, length = r.w * .4, x = r.x - r.w / 2, z = r.z - r.d * .15
      if (room.partitionHeight >= wallHeight) {
        if (length > .92) obstacles.push(footprintPolygon([x + (length - .92) / 2, z], length - .92, WALL_T, 0))
        obstacles.push(footprintPolygon([x + length - .06, z], .12, WALL_T, 0))
      } else obstacles.push(footprintPolygon([x + length / 2, z], length, WALL_T, 0))
    }
  }
  for (const item of furniture) {
    if (!blocksEye(item)) continue
    const owner = rooms.find(r => r.room.id === item.roomId)?.room, model = getModel(item.modelId)
    if (!owner || !model || model.mount === 'ceiling' || model.id === 'builtin:rug' || (model.height ?? Infinity) <= .05) continue
    const [w, d] = item.wallMount ? [furnitureSize(item)[0], furnitureSize(item)[2]] : footprintOf(model, item.params, item.scale)
    obstacles.push(footprintPolygon([owner.rect.x + item.position[0], owner.rect.z + item.position[1]], w, d, item.rotationY))
  }
  const covered: PlanPoint[][] = []
  const pieces = floors.flatMap(polygon => { const result = floorPieces(polygon, covered); covered.push(polygon); return result })
  const boundaries = polygonBoundarySegments(pieces)
  const edges = [...boundaries, ...obstacles.flatMap(p => p.map((a, i): [PlanPoint, PlanPoint] => [a, p[(i + 1) % p.length]]))]
  const fits = (p: PlanPoint) => p.every(Number.isFinite) && pieces.some(poly => pointInPolygon(p, poly)) &&
    !obstacles.some(poly => pointInPolygon(p, poly)) && edges.every(([a, b]) => edgeDistance(p, a, b) > EPS)
  const clear = (a: PlanPoint, b: PlanPoint) => fits(a) && fits(b) && edges.every(([c, d]) => segmentDistance(a, b, c, d) > EPS)
  const points = floors.flat(), xs = points.map(p => p[0]), zs = points.map(p => p[1])
  const x0 = Math.min(...xs), z0 = Math.min(...zs), width = Math.ceil((Math.max(...xs) - x0) / STEP) + 1, depth = Math.ceil((Math.max(...zs) - z0) / STEP) + 1
  const gridCount = width * depth, portals = doors.filter(door => fits(door.point))
  if (!Number.isFinite(gridCount) || gridCount > 200_000) throw new Error('此楼层为空或范围过大，暂不能建立漫游路线')
  const count = gridCount + portals.length
  const at = (i: number): PlanPoint => i < gridCount ? [x0 + (i % width) * STEP, z0 + Math.floor(i / width) * STEP] : portals[i - gridCount].point
  const valid = new Int8Array(count)
  const isValid = (i: number) => { if (!valid[i]) valid[i] = fits(at(i)) ? 1 : -1; return valid[i] === 1 }
  // Door centers remain reachable even when no grid point falls inside the opening.
  const links = new Map<number, number[]>()
  portals.forEach((door, k) => {
    const portal = gridCount + k, x = Math.round((door.point[0] - x0) / STEP), z = Math.round((door.point[1] - z0) / STEP), range = Math.ceil(door.reach / STEP)
    for (let dx = -range; dx <= range; dx++) for (let dz = -range; dz <= range; dz++) {
      if (x + dx < 0 || x + dx >= width || z + dz < 0 || z + dz >= depth) continue
      const i = (z + dz) * width + x + dx
      if (!isValid(i) || !clear(door.point, at(i))) continue
      links.set(portal, [...(links.get(portal) ?? []), i]); links.set(i, [...(links.get(i) ?? []), portal])
    }
  })
  function nearest(p: PlanPoint) {
    const x = Math.round((p[0] - x0) / STEP), z = Math.round((p[1] - z0) / STEP), candidates: number[] = []
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      if (x + dx >= 0 && x + dx < width && z + dz >= 0 && z + dz < depth) candidates.push((z + dz) * width + x + dx)
    }
    portals.forEach((_, k) => candidates.push(gridCount + k))
    return candidates.sort((a, b) => distance(at(a), p) - distance(at(b), p)).find(i => isValid(i) && clear(p, at(i)))
  }
  function path(from: PlanPoint, to: PlanPoint): PlanPoint[] | null {
    if (!fits(from) || !fits(to)) return null
    if (clear(from, to)) return [from, to]
    const start = nearest(from), end = nearest(to)
    if (start === undefined || end === undefined) return null
    const parent = new Int32Array(count).fill(-1), queue = new Int32Array(count)
    queue[0] = start; parent[start] = start
    let tail = 1
    for (let head = 0; head < tail && parent[end] === -1; head++) {
      const i = queue[head], x = i % width, z = Math.floor(i / width)
      const neighbors = [...(links.get(i) ?? [])]
      if (i < gridCount) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (x + dx >= 0 && x + dx < width && z + dz >= 0 && z + dz < depth) neighbors.push(i + dz * width + dx)
      }
      for (const next of neighbors) {
        if (parent[next] !== -1 || !isValid(next) || !clear(at(i), at(next))) continue
        parent[next] = i; queue[tail++] = next
      }
    }
    if (parent[end] === -1) return null
    const route: PlanPoint[] = [to]
    for (let i = end; i !== start; i = parent[i]) route.push(at(i))
    route.push(at(start), from); route.reverse()
    const result = [from]
    for (let i = 0; i < route.length - 1;) {
      let next = route.length - 1
      while (next > i + 1 && !clear(route[i], route[next])) next--
      result.push(route[next]); i = next
    }
    return result
  }
  function start(roomId: string): PlanPoint | null {
    const r = rooms.find(r => r.room.id === roomId)
    if (!r) return null
    const { x, z, w, d } = r.room.rect, candidates: PlanPoint[] = [[x, z]]
    for (let ix = 1; ix < 20; ix++) for (let iz = 1; iz < 20; iz++) candidates.push([x - w / 2 + w * ix / 20, z - d / 2 + d * iz / 20])
    return candidates.sort((a, b) => distance(a, [x, z]) - distance(b, [x, z])).find(p => pointInPolygon(p, r.polygon) && fits(p)) ?? null
  }
  return { rooms, fits, clear, path, start }
}
export type WalkMap = ReturnType<typeof createWalkMap>
