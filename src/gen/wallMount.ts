import { footprintOf, getModel, type FurnitureInstance, type WallMount, type WallHost, type ModelDef } from '../models/registry'
import type { HomeDef } from '../state/home'
import type { PlanPoint } from '../state/architecture'
import { clampedDoorways, deriveWalls, WALL_T } from './walls'
import { footprintPolygon, pointInPolygon, polygonContainsPolygon, wallFootprint, wallLength } from './architectureGeometry'

// Measured from the same uniformly fitted GLB bounds as EdgedModel; front is local +Z.
export const WALL_MODELS: Record<string, { size: [number, number, number]; yaw: number }> = {
  'builtin:tv': { size: [1.1, .61875, .035], yaw: 0 },
  'kenney:lamp-wall': { size: [.3, .122840485, .199001595], yaw: 0 },
  'kenney:bathroom-mirror': { size: [.5, .721153934, .239596483], yaw: 0 },
  'kenney:kitchen-cabinet-upper': { size: [.8, .725581412, .409302306], yaw: 0 },
  'kenney:kitchen-cabinet-upper-double': { size: [.8, .725581412, .409302306], yaw: 0 },
  'kenney:kitchen-cabinet-upper-low': { size: [.8, .362790706, .409302306], yaw: 0 },
  'kaykit:pictureframe-large-a': { size: [.59, .700990051, .116831720], yaw: 0 },
  'kaykit:pictureframe-large-b': { size: [1.17, .702000056, .117000043], yaw: 0 },
}
export function wallModelSpec(id: string, model = getModel(id)) {
  if (Object.hasOwn(WALL_MODELS, id)) return WALL_MODELS[id]
  const config = model?.kind === 'upload' ? model.wallMountConfig : null
  if (!config) return undefined
  const [w,h,d] = config.size
  return { size: (config.turn % 2 ? [d,h,w] : [w,h,d]) as [number,number,number], yaw: config.turn * Math.PI / 2 }
}
export const canWallMount = (id: string, model = getModel(id)) => !!wallModelSpec(id, model)
export function furnitureSize(item: FurnitureInstance, model = getModel(item.modelId)): [number, number, number] {
  if (item.dimensions) return item.dimensions.map(v => v * item.scale) as [number, number, number]
  const spec = wallModelSpec(item.modelId, model)
  if (item.wallMount && spec) {
    const size = item.modelId === 'builtin:tv' ? [Number(item.params.Width ?? 1.1), Number(item.params.Width ?? 1.1) * 9 / 16, .035] : spec.size
    return size.map(v => v * item.scale) as [number, number, number]
  }
  const [w, d] = model ? footprintOf(model, item.params, item.scale, item.dimensions) : [.5, .5]
  return [w, Number(item.params.Height ?? model?.height ?? 1) * item.scale, d]
}
export function furnitureBottom(item: FurnitureInstance, all: FurnitureInstance[], height: number, model = getModel(item.modelId)): number {
  if (item.wallMount) return item.wallMount.bottom
  if (item.supportId) {
    const support = all.find(f => f.id === item.supportId)
    if (support && !support.supportId) return furnitureBottom(support, all, height) + furnitureSize(support)[1]
  }
  if (model?.mount === 'ceiling') return height - furnitureSize(item, model)[1]
  if (item.modelId === 'builtin:tv') {
    const bench = all.find(f => f.roomId === item.roomId && f.modelId === 'builtin:tv-bench' && Math.hypot(f.position[0] - item.position[0], f.position[1] - item.position[1]) < .06)
    return Number(bench?.params.Height ?? .45)
  }
  return 0
}
export function blocksEye(item: FurnitureInstance): boolean {
  return !item.wallMount || item.wallMount.bottom <= 1.6 && item.wallMount.bottom + furnitureSize(item)[1] >= 1.6
}
type Hole = { from: number; to: number; bottom: number; top: number }
export interface MountSurface {
  host: WallHost; side: 1 | -1; origin: PlanPoint; tangent: PlanPoint; normal: PlanPoint
  from: number; to: number; height: number; holes: Hole[]
}
const sameHost = (a: WallHost, b: WallHost) => a.kind === b.kind && (a.kind === 'wall' ? b.kind === 'wall' && a.wallId === b.wallId : a.kind === 'room' ? b.kind === 'room' && a.side === b.side : true)
const along = (p: PlanPoint, origin: PlanPoint, u: PlanPoint) => (p[0] - origin[0]) * u[0] + (p[1] - origin[1]) * u[1]
export const surfacePoint = (s: MountSurface, at: number, distance = 0): PlanPoint => [s.origin[0] + s.tangent[0] * at + s.normal[0] * distance, s.origin[1] + s.tangent[1] * at + s.normal[1] * distance]
export function roomPolygon(home: HomeDef, id: string): PlanPoint[] {
  const room = home.rooms.find(r => r.id === id)
  return home.architecture?.spaces.find(s => s.id === id)?.polygon ?? (room ? footprintPolygon([room.rect.x, room.rect.z], room.rect.w, room.rect.d, 0) : [])
}
export function mountSurfaces(home: HomeDef, roomId: string, height: number): MountSurface[] {
  const room = home.rooms.find(r => r.id === roomId)
  if (!room) return []
  const result: MountSurface[] = [], plan = home.architecture
  if (plan) {
    const space = plan.spaces.find(s => s.id === roomId)
    if (!space || !['room', 'balcony'].includes(space.kind)) return []
    for (const wall of plan.walls.filter(w => w.levelId === space.levelId && w.kind !== 'railing')) {
      const length = wallLength(wall), tangent: PlanPoint = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length]
      for (const side of [1, -1] as const) {
        const normal: PlanPoint = [-tangent[1] * side, tangent[0] * side]
        result.push({ host: { kind: 'wall', wallId: wall.id }, side, tangent, normal,
          origin: [wall.start[0] + normal[0] * wall.thickness / 2, wall.start[1] + normal[1] * wall.thickness / 2], from: 0, to: length, height: wall.height,
          holes: plan.openings.filter(o => o.wallId === wall.id).map(o => ({ from: o.offset - o.width / 2, to: o.offset + o.width / 2, bottom: o.sill, top: o.sill + o.height })) })
      }
    }
  } else {
    const r = room.rect, walls = deriveWalls(home, height)
    for (const side of ['n', 's', 'w', 'e'] as const) {
      const horizontal = side === 'n' || side === 's', tangent: PlanPoint = horizontal ? [1, 0] : [0, 1]
      const base: PlanPoint = [r.x - r.w / 2 + (side === 'e' ? r.w : 0), r.z - r.d / 2 + (side === 's' ? r.d : 0)]
      const normal: PlanPoint = side === 'n' ? [0, 1] : side === 's' ? [0, -1] : side === 'w' ? [1, 0] : [-1, 0]
      for (const seg of walls) {
        if (seg.axis !== (horizontal ? 'x' : 'z') || Math.abs((seg.from[0] - base[0]) * normal[0] + (seg.from[1] - base[1]) * normal[1]) > 1e-5) continue
        const start = along(seg.from, base, tangent), end = along(seg.to, base, tangent), length = end - start
        const from = Math.max(0, start), to = Math.min(horizontal ? r.w : r.d, end)
        if (to <= from) continue
        const inset = seg.kind === 'int' ? WALL_T / 2 : 0
        const holes = clampedDoorways(seg, length).map(d => ({ from: start + d.dl, to: start + d.dr, bottom: 0, top: 2.05 }))
        const top = Math.min(2.4, seg.height - .25)
        for (const w of seg.windows) {
          const lo = Math.max(.02, w.u - w.w / 2), hi = Math.min(length - .02, w.u + w.w / 2)
          if (hi - lo >= .25 && top - .55 >= .25) holes.push({ from: start + lo, to: start + hi, bottom: .55, top })
        }
        result.push({ host: { kind: 'room', side }, side: 1, origin: [base[0] + normal[0] * inset, base[1] + normal[1] * inset], tangent, normal, from, to, height: seg.height, holes })
      }
    }
    if (room.partitionHeight > 0) for (const side of [1, -1] as const) {
      const length = r.w * .4, full = room.partitionHeight >= height
      result.push({ host: { kind: 'partition' }, side, origin: [r.x - r.w / 2, r.z - r.d * .15 + side * WALL_T / 2], tangent: [1, 0], normal: [0, side], from: 0, to: length, height: room.partitionHeight,
        holes: full ? [{ from: length - .92, to: length - .12, bottom: 0, top: 2.05 }] : [] })
    }
  }
  return result
}
export function validWallMount(value: unknown): value is WallMount {
  const m = value as WallMount | null, host = m?.host
  return !!m && !!host && (m.side === 1 || m.side === -1) && Number.isFinite(m.offset) && Number.isFinite(m.bottom) && m.bottom >= 0 &&
    (host.kind === 'wall' ? typeof host.wallId === 'string' && !!host.wallId : host.kind === 'room' ? ['n','s','e','w'].includes(host.side) : host.kind === 'partition')
}
export function mountPose(home: HomeDef, item: FurnitureInstance, height: number, model = getModel(item.modelId)): FurnitureInstance | null {
  const m = item.wallMount, room = home.rooms.find(r => r.id === item.roomId)
  if (!room || !validWallMount(m) || !canWallMount(item.modelId, model) || !Number.isFinite(item.scale) || item.scale <= 0) return null
  const [w, h, d] = furnitureSize(item, model)
  if (![w,h,d].every(v => Number.isFinite(v) && v > 0)) return null
  const surface = mountSurfaces(home, item.roomId, height).find(s => sameHost(s.host, m.host) && s.side === m.side && m.offset - w / 2 >= s.from - 1e-6 && m.offset + w / 2 <= s.to + 1e-6 && m.bottom + h <= s.height + 1e-6 && !s.holes.some(o => m.offset + w / 2 > o.from && m.offset - w / 2 < o.to && m.bottom + h > o.bottom && m.bottom < o.top))
  if (!surface) return null
  const center = surfacePoint(surface, m.offset, .01 + d / 2), rotationY = Math.atan2(surface.normal[0], surface.normal[1])
  const polygon = footprintPolygon(center, w, d, rotationY), space = roomPolygon(home, item.roomId)
  const plan = home.architecture
  const holes = plan ? plan.walls.filter(wall => wall.levelId === plan.spaces.find(s => s.id === item.roomId)?.levelId && wall.height > m.bottom && (m.host.kind !== 'wall' || wall.id !== m.host.wallId)).map(w => wallFootprint(w, plan.walls)) : deriveWalls(home, height).filter(w => w.height > m.bottom).map(w => {
    const length = Math.hypot(w.to[0] - w.from[0], w.to[1] - w.from[1]), off = w.kind === 'ext' ? WALL_T / 2 : 0
    return footprintPolygon([(w.from[0] + w.to[0]) / 2 + (w.normal?.[0] ?? 0) * off, (w.from[1] + w.to[1]) / 2 + (w.normal?.[1] ?? 0) * off], length, WALL_T, w.axis === 'x' ? 0 : -Math.PI / 2)
  })
  if (!plan && m.host.kind !== 'partition' && room.partitionHeight > m.bottom) holes.push(footprintPolygon([room.rect.x - room.rect.w * .3, room.rect.z - room.rect.d * .15], room.rect.w * .4, WALL_T, 0))
  if (!polygonContainsPolygon(space, polygon, holes) || !pointInPolygon(surfacePoint(surface, m.offset, .02), space)) return null
  const position: PlanPoint = [center[0] - room.rect.x, center[1] - room.rect.z]
  return position.every((v, i) => Math.abs(v - item.position[i]) < 1e-8) && Math.abs(rotationY - item.rotationY) < 1e-8 ? item : { ...item, position, rotationY }
}
function rectanglesOverlap(a: PlanPoint[], b: PlanPoint[]): boolean {
  for (const p of [a, b]) for (let i = 0; i < 2; i++) {
    const normal: PlanPoint = [p[i + 1][1] - p[i][1], p[i][0] - p[i + 1][0]]
    const pa = a.map(v => v[0] * normal[0] + v[1] * normal[1]), pb = b.map(v => v[0] * normal[0] + v[1] * normal[1])
    if (Math.min(...pa) >= Math.max(...pb) - 1e-7 || Math.min(...pb) >= Math.max(...pa) - 1e-7) return false
  }
  return true
}
export function furnitureOverlaps(home: HomeDef, item: FurnitureInstance, other: FurnitureInstance, all: FurnitureInstance[], height: number, models: ModelDef[] = []): boolean {
  if (item.id === other.id) return false
  const a = home.rooms.find(r => r.id === item.roomId), b = home.rooms.find(r => r.id === other.roomId)
  if (!a || !b) return false
  if (home.architecture && home.architecture.spaces.find(s => s.id === a.id)?.levelId !== home.architecture.spaces.find(s => s.id === b.id)?.levelId) return false
  const am = models.find(m => m.id === item.modelId) ?? getModel(item.modelId), bm = models.find(m => m.id === other.modelId) ?? getModel(other.modelId)
  const [aw, ah, ad] = furnitureSize(item, am), [bw, bh, bd] = furnitureSize(other, bm)
  const levelHeight = home.architecture?.levels.find(l => l.id === home.architecture?.spaces.find(s => s.id === a.id)?.levelId)?.height ?? height
  const ay = furnitureBottom(item, all, levelHeight, am), by = furnitureBottom(other, all, levelHeight, bm)
  if (ay + ah <= by + 1e-6 || by + bh <= ay + 1e-6) return false
  return rectanglesOverlap(footprintPolygon([a.rect.x + item.position[0], a.rect.z + item.position[1]], aw, ad, item.rotationY), footprintPolygon([b.rect.x + other.position[0], b.rect.z + other.position[1]], bw, bd, other.rotationY))
}
/** Same mounted piece at the same pose, size and mount: this edit left it untouched. */
function sameMountedItem(a: FurnitureInstance, b: FurnitureInstance): boolean {
  return a.modelId === b.modelId && a.roomId === b.roomId && a.rotationY === b.rotationY && a.scale === b.scale
    && a.position[0] === b.position[0] && a.position[1] === b.position[1]
    && JSON.stringify(a.params) === JSON.stringify(b.params)
    && JSON.stringify(a.dimensions ?? null) === JSON.stringify(b.dimensions ?? null)
    && JSON.stringify(a.wallMount) === JSON.stringify(b.wallMount)
}
export function resolveWallFurniture(home: HomeDef, furniture: FurnitureInstance[], height: number, models: ModelDef[] = [], previous?: FurnitureInstance[]): FurnitureInstance[] {
  const next = furniture.map(f => {
    if (f.wallMount === undefined) return f
    const pose = mountPose(home, f, height, models.find(m => m.id === f.modelId) ?? getModel(f.modelId))
    if (!pose) throw new Error('壁挂位置无效，请避开门窗和墙角，或先移动/移除壁挂家具')
    return pose
  })
  for (const f of next) {
    if (!f.wallMount) continue
    // Only a mounted piece this edit moved or resized must stay clear; adding or moving floor pieces next to it must not fail the edit.
    if (previous?.some(item => item.id === f.id && sameMountedItem(item, f))) continue
    if (next.some(other => furnitureOverlaps(home, f, other, next, height, models))) throw new Error('壁挂家具与其他家具重叠，请调整位置或高度')
  }
  return next.every((f, i) => f === furniture[i]) ? furniture : next
}
export function mountAt(surface: MountSurface, item: FurnitureInstance, point: [number, number, number], keepHeight = false): WallMount {
  const h = furnitureSize({ ...item, wallMount: { host: surface.host, side: surface.side, bottom: 0, offset: 0 } })[1]
  return { host: surface.host, side: surface.side, offset: along([point[0], point[2]], surface.origin, surface.tangent), bottom: keepHeight && item.wallMount ? item.wallMount.bottom : Math.max(0, Math.min(surface.height - h, point[1] - h / 2)) }
}
