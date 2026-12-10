import type { HomeDef, RoomDef } from '../state/home'
import type { PlanPoint } from '../state/architecture'
import { footprintOf, getModel, type FurnitureInstance } from '../models/registry'
import { blocksEye, furnitureSize } from '../gen/wallMount'
import { architecturalObstacles } from '../gen/architecturalFurniture'
import { footprintPolygon, polygonContainsFootprint } from '../gen/architectureGeometry'

export const TOUR_LIMIT = 100 * 1024 * 1024
export interface TourHotspot { id: string; target: string; yaw: number; pitch: number }
export interface TourNode {
  id: string; name: string; levelId: string; levelName: string
  position: [number, number, number]; image: string; hotspots: TourHotspot[]
}
export interface PanoramaTour { format: 'home3d-tour'; version: 1; nodes: TourNode[] }
export interface TourRoom { room: RoomDef; polygon: PlanPoint[]; levelId: string; levelName: string; height: number }

export function tourRooms(home: HomeDef, wallHeight: number): TourRoom[] {
  return home.rooms.flatMap(room => {
    const space = home.architecture?.spaces.find(s => s.id === room.id)
    if (home.architecture && space?.kind !== 'room' || !home.architecture && room.type === 'balcony') return []
    const level = home.architecture?.levels.find(l => l.id === space?.levelId)
    return [{ room, polygon: space?.polygon ?? footprintPolygon([room.rect.x, room.rect.z], room.rect.w, room.rect.d, 0),
      levelId: level?.id ?? 'base', levelName: level?.name ?? '本层', height: level?.height ?? wallHeight }]
  })
}

export function viewpointFits(home: HomeDef, furniture: FurnitureInstance[], room: TourRoom, at: PlanPoint): boolean {
  if (!at.every(Number.isFinite) || room.height < 1.8) return false
  const holes = home.architecture ? architecturalObstacles(home.architecture, room.levelId) : []
  for (const item of furniture) {
    if (!blocksEye(item)) continue
    const owner = home.rooms.find(r => r.id === item.roomId), model = getModel(item.modelId)
    if (!owner || !model || model.mount === 'ceiling' || model.mount === 'wall' || model.id === 'builtin:rug' || (model.height ?? Infinity) <= .05) continue
    if (home.architecture && !home.architecture.spaces.some(s => s.id === owner.id && s.levelId === room.levelId)) continue
    const [w, d] = item.wallMount ? [furnitureSize(item)[0], furnitureSize(item)[2]] : footprintOf(model, item.params, item.scale, item.dimensions)
    holes.push(footprintPolygon([owner.rect.x + item.position[0], owner.rect.z + item.position[1]], w, d, item.rotationY))
  }
  // A small standing clearance also keeps the near plane out of walls.
  if (!home.architecture && room.room.partitionHeight > 0) {
    const r = room.room.rect
    holes.push(footprintPolygon([r.x - r.w * .3, r.z - r.d * .15], r.w * .4, .12, 0))
  }
  return polygonContainsFootprint(room.polygon, at, .4, .4, 0, holes)
}

export function suggestViewpoint(home: HomeDef, furniture: FurnitureInstance[], room: TourRoom): PlanPoint | null {
  const { x, z, w, d } = room.room.rect
  const points: PlanPoint[] = [[x, z]]
  for (let ix = 1; ix < 20; ix++) for (let iz = 1; iz < 20; iz++) points.push([x - w / 2 + w * ix / 20, z - d / 2 + d * iz / 20])
  points.sort((a, b) => Math.hypot(a[0] - x, a[1] - z) - Math.hypot(b[0] - x, b[1] - z))
  return points.find(at => viewpointFits(home, furniture, room, at)) ?? null
}

const requireValue = (value: unknown, message: string): void => { if (!value) throw new Error(`漫游文件无效：${message}`) }
const object = (value: unknown): Record<string, unknown> => {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), '对象格式')
  return value as Record<string, unknown>
}
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Check JPEG headers before decoding so a small compressed image cannot request an enormous bitmap. */
export function jpegBytes(data: unknown): Uint8Array<ArrayBuffer> {
  requireValue(typeof data === 'string' && data.length < TOUR_LIMIT && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(data), '仅支持内嵌 JPEG')
  const raw = atob((data as string).split(',')[1]), bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
  requireValue(bytes[0] === 255 && bytes[1] === 216, 'JPEG 文件头')
  for (let p = 2; p + 3 < bytes.length;) {
    requireValue(bytes[p++] === 255, 'JPEG 标记')
    while (bytes[p] === 255) p++
    const marker = bytes[p++]
    if (marker === 218 || marker === 217) break
    const size = bytes[p] * 256 + bytes[p + 1]
    requireValue(size >= 2 && p + size <= bytes.length, 'JPEG 数据长度')
    if ([192, 193, 194].includes(marker)) {
      requireValue(size >= 8 && bytes[p + 3] * 256 + bytes[p + 4] === 1024 && bytes[p + 5] * 256 + bytes[p + 6] === 2048, '图片须为 2048 × 1024')
      return bytes
    }
    p += size
  }
  throw new Error('漫游文件无效：缺少 JPEG 尺寸')
}

export function validateTour(value: unknown): PanoramaTour {
  const root = object(value)
  requireValue(root.format === 'home3d-tour' && root.version === 1, '不支持的版本')
  requireValue(Array.isArray(root.nodes) && root.nodes.length > 0 && root.nodes.length <= 100, '房间数量须为 1–100')
  const ids = new Set<string>(), hotspotIds = new Set<string>()
  const nodes = (root.nodes as unknown[]).map(value => {
    const n = object(value)
    requireValue(text(n.id) && !ids.has(n.id) && text(n.name) && text(n.levelId) && text(n.levelName), '房间名称或重复 ID')
    ids.add(n.id as string)
    requireValue(Array.isArray(n.position) && n.position.length === 3 && n.position.every(finite), '观看点坐标')
    jpegBytes(n.image)
    requireValue(Array.isArray(n.hotspots) && n.hotspots.length <= 100, '热点数量')
    const hotspots = (n.hotspots as unknown[]).map(value => {
      const h = object(value)
      requireValue(text(h.id) && !hotspotIds.has(h.id) && text(h.target) && h.target !== n.id && finite(h.yaw) && Math.abs(h.yaw) <= Math.PI && finite(h.pitch) && Math.abs(h.pitch) <= Math.PI / 2, '热点数据')
      hotspotIds.add(h.id as string)
      return { id: h.id, target: h.target, yaw: h.yaw, pitch: h.pitch } as TourHotspot
    })
    return { id: n.id, name: n.name, levelId: n.levelId, levelName: n.levelName, position: [...n.position as number[]], image: n.image, hotspots } as TourNode
  })
  requireValue(nodes.every(n => n.hotspots.every(h => ids.has(h.target))), '热点目标不存在')
  return { format: 'home3d-tour', version: 1, nodes }
}

export async function readTour(file: File): Promise<PanoramaTour> {
  requireValue(file.size <= TOUR_LIMIT, '文件超过 100 MB')
  const tour = validateTour(JSON.parse(await file.text()))
  for (const node of tour.nodes) {
    const bitmap = await createImageBitmap(new Blob([jpegBytes(node.image)], { type: 'image/jpeg' }))
    const valid = bitmap.width === 2048 && bitmap.height === 1024
    bitmap.close()
    requireValue(valid, 'JPEG 解码尺寸')
  }
  return tour
}

export function tourBlob(tour: PanoramaTour): Blob {
  const blob = new Blob([JSON.stringify(validateTour(tour))], { type: 'application/json' })
  requireValue(blob.size <= TOUR_LIMIT, '文件超过 100 MB，请减少房间')
  return blob
}

export async function prepareRenderedPanorama(image: string): Promise<string> {
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(image)) throw new Error('AI 返回的图片格式无效')
  const bitmap = await createImageBitmap(await (await fetch(image)).blob())
  try {
    if (bitmap.width !== bitmap.height * 2) throw new Error('AI 返回的图片不是 2:1 全景，已保留原图。')
    const canvas = document.createElement('canvas')
    canvas.width = 2048; canvas.height = 1024
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法转换全景图片')
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', .94)
  } finally { bitmap.close() }
}
