import { BufferGeometry, Float32BufferAttribute } from 'three'
import type { HomeDef } from '../state/home'
import type { PlanPoint } from '../state/architecture'
import { roomPolygon } from '../gen/wallMount'
import { clipSegmentToPolygon, signedPolygonArea, triangulatePolygon } from '../gen/architectureGeometry'

export interface FinishSurface {
  floor?: boolean
  levelId?: string
  offset?: [number, number, number]
  wall?: { start: PlanPoint; end: PlanPoint; thickness: number }
  partitionRoom?: string
}
type Plane = [number, number, number, number]
type Region = { index: number; side: number; planes: Plane[] }
type Vertex = number[] // position, normal, UV; interpolation preserves texture continuity.
const EPS = 1e-7

function clip(vertices: Vertex[], plane: Plane, sign: number): Vertex[] {
  const value = (v: Vertex) => sign * (v[0] * plane[0] + v[1] * plane[1] + v[2] * plane[2] + plane[3])
  const result: Vertex[] = []
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i], b = vertices[(i + 1) % vertices.length], da = value(a), db = value(b)
    if (da >= -EPS) result.push(a)
    if (da > EPS && db < -EPS || da < -EPS && db > EPS) {
      const t = da / (da - db)
      result.push(a.map((n, j) => n + (b[j] - n) * t))
    }
  }
  return result
}

/** Split existing faces into disjoint material regions; never changes the floor coverage or wall openings. */
export function finishGeometry(source: BufferGeometry, home: HomeDef, surface: FinishSurface): BufferGeometry {
  const rooms = home.rooms.filter(r => !home.architecture || home.architecture.spaces.some(s => s.id === r.id
    && (!surface.levelId || s.levelId === surface.levelId) && ['room', 'balcony'].includes(s.kind)))
  const regions: Region[] = [], offset = surface.offset ?? [0, 0, 0]
  for (let i = 0; i < rooms.length; i++) {
    const room = rooms[i], polygon = roomPolygon(home, room.id), index = i + 1
    if (surface.floor) {
      for (const triangle of triangulatePolygon(polygon)) {
        const local = triangle.map(p => [p[0] - offset[0], p[1] - offset[2]] as PlanPoint)
        const planes: Plane[] = local.map((a, j) => {
          const b = local[(j + 1) % 3], dx = b[0] - a[0], dz = b[1] - a[1]
          return [-dz, 0, dx, dz * a[0] - dx * a[1]]
        })
        regions.push({ index, side: 0, planes })
      }
    } else if (surface.partitionRoom === room.id) {
      regions.push({ index, side: 1, planes: [] }, { index, side: -1, planes: [] })
    } else if (surface.wall) {
      const { start, end, thickness } = surface.wall
      const length = Math.hypot(end[0] - start[0], end[1] - start[1])
      if (length < EPS) continue
      const ux = (end[0] - start[0]) / length, uz = (end[1] - start[1]) / length
      for (const side of [1, -1]) {
        const distance = side * (thickness / 2 + .0001)
        const a: PlanPoint = [start[0] - uz * distance, start[1] + ux * distance]
        const b: PlanPoint = [end[0] - uz * distance, end[1] + ux * distance]
        for (const [p, q] of clipSegmentToPolygon(a, b, polygon)) {
          const from = (p[0] - start[0]) * ux + (p[1] - start[1]) * uz
          const to = (q[0] - start[0]) * ux + (q[1] - start[1]) * uz
          regions.push({ index, side, planes: [[1,0,0,-from], [-1,0,0,to]] })
        }
      }
      const ccw = signedPolygonArea(polygon) > 0 ? polygon : [...polygon].reverse()
      for (let j = 0; j < ccw.length; j++) {
        const a = ccw[j], b = ccw[(j + 1) % ccw.length], dx = b[0] - a[0], dz = b[1] - a[1], edge = Math.hypot(dx, dz)
        if (edge < EPS || Math.abs((dx * ux + dz * uz) / edge) < .99) continue
        const local = (p: PlanPoint) => [(p[0] - start[0]) * ux + (p[1] - start[1]) * uz, -(p[0] - start[0]) * uz + (p[1] - start[1]) * ux]
        const pa = local(a), pb = local(b), side = Math.sign(dx * ux + dz * uz)
        // Room traces may stop short of the physical wall face, including repaired wall-foot gaps.
        if (Math.max(Math.abs(pa[1]), Math.abs(pb[1])) > thickness / 2 + .2 + EPS
          || (pa[1] + pb[1]) / 2 * side < -thickness / 2 - EPS) continue
        const from = Math.max(0, Math.min(pa[0], pb[0])), to = Math.min(length, Math.max(pa[0], pb[0]))
        if (to - from > EPS) regions.push({ index, side, planes: [[1,0,0,-from], [-1,0,0,to]] })
      }
    }
  }
  const buckets: Vertex[][] = Array.from({ length: rooms.length + 1 }, () => [])
  const p = source.getAttribute('position'), n = source.getAttribute('normal'), uv = source.getAttribute('uv')
  const count = source.index?.count ?? p.count
  const vertex = (at: number) => {
    const i = source.index?.getX(at) ?? at
    return [p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i), uv.getX(i), uv.getY(i)]
  }
  const append = (polygon: Vertex[], index: number) => {
    for (let i = 1; i < polygon.length - 1; i++) {
      const a = polygon[0], b = polygon[i], c = polygon[i + 1]
      const ab = [b[0]-a[0], b[1]-a[1], b[2]-a[2]], ac = [c[0]-a[0], c[1]-a[1], c[2]-a[2]]
      if (Math.hypot(ab[1]*ac[2]-ab[2]*ac[1], ab[2]*ac[0]-ab[0]*ac[2], ab[0]*ac[1]-ab[1]*ac[0]) > EPS) buckets[index].push(a, b, c)
    }
  }
  for (let i = 0; i < count; i += 3) {
    const triangle = [vertex(i), vertex(i+1), vertex(i+2)], normal = triangle[0]
    const side = surface.floor ? normal[4] > .99 ? 0 : 2 : Math.abs(normal[5]) > .99 ? Math.sign(normal[5]) : 2
    let remaining = [triangle]
    for (const region of regions) {
      if (region.side !== side) continue
      const next: Vertex[][] = []
      for (const polygon of remaining) {
        let inside = polygon
        for (const plane of region.planes) {
          const outside = clip(inside, plane, -1)
          if (outside.length >= 3) next.push(outside)
          inside = clip(inside, plane, 1)
          if (inside.length < 3) break
        }
        append(inside, region.index)
      }
      remaining = next
    }
    remaining.forEach(polygon => append(polygon, 0))
  }
  const geometry = new BufferGeometry(), positions: number[] = [], normals: number[] = [], uvs: number[] = []
  for (let i = 0; i < buckets.length; i++) {
    geometry.addGroup(positions.length / 3, buckets[i].length, i)
    for (const v of buckets[i]) { positions.push(v[0],v[1],v[2]); normals.push(v[3],v[4],v[5]); uvs.push(v[6],v[7]) }
  }
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  geometry.userData.finishRooms = rooms.map(r => r.id)
  return geometry
}
