import { footprintOf, getModel, type FurnitureInstance, type ModelDef } from '../models/registry'
import type { HomeDef } from '../state/home'
import { boxAt, clamp, fitsInRoom } from '../lib/geom'
import { architecturalFurnitureFits } from './architecturalFurniture'

export function withoutSupport(item: FurnitureInstance): FurnitureInstance {
  if (item.supportId === undefined) return item
  const { supportId: _support, supportOffset: _offset, ...floorItem } = item
  return floorItem
}

export function supportOffsetAt(host: FurnitureInstance, x: number, z: number): [number, number] {
  const [w, d] = footprintOf(getModel(host.modelId)!, host.params, host.scale, host.dimensions)
  const dx = x - host.position[0], dz = z - host.position[1]
  const c = Math.cos(host.rotationY), s = Math.sin(host.rotationY)
  return [clamp((c * dx - s * dz) / w, -.5, .5), clamp((s * dx + c * dz) / d, -.5, .5)]
}

export function resolveFurnitureSupports(items: FurnitureInstance[], home?: HomeDef, strict = false, models: ModelDef[] = []) {
  if (!items.some(f => f.supportId !== undefined || f.supportOffset !== undefined)) return items
  const byId = new Map(items.map(f => [f.id, f]))
  const occupied = new Set<string>()
  const modelOf = (f: FurnitureInstance) => models.find(m => m.id === f.modelId) ?? getModel(f.modelId)
  const floorItem = (f: FurnitureInstance) => !f.wallMount && modelOf(f)?.mount !== 'ceiling'
  const fits = (f: FurnitureInstance) => {
    if (!home) return true
    const room = home.rooms.find(r => r.id === f.roomId), model = modelOf(f)
    if (!room || !model) return false
    if (home.architecture) return architecturalFurnitureFits(home, f, model)
    const [w,d] = footprintOf(model, f.params, f.scale, f.dimensions)
    return fitsInRoom(boxAt(...f.position, w, d, f.rotationY), room.rect.w, room.rect.d)
  }
  const next = items.map(f => {
    const offset = f.supportOffset
    if (offset !== undefined && (f.supportId === undefined || !Array.isArray(offset) || offset.length !== 2 ||
        !offset.every(v => Number.isFinite(v) && Math.abs(v) <= .5))) {
      throw new Error('家具台面位置无效')
    }
    if (f.supportId === undefined) return f
    const host = byId.get(f.supportId)
    if (!host || host === f || host.supportId !== undefined || occupied.has(host.id) ||
        host.roomId !== f.roomId || !floorItem(f) || !floorItem(host)) {
      if (strict) throw new Error('请选择同一房间内、台面空闲的落地家具')
      return withoutSupport(f)
    }
    occupied.add(host.id)
    let position = host.position
    if (offset) {
      const [w, d] = footprintOf(modelOf(host)!, host.params, host.scale, host.dimensions)
      const x = offset[0] * w, z = offset[1] * d, c = Math.cos(host.rotationY), s = Math.sin(host.rotationY)
      position = [host.position[0] + c * x + s * z, host.position[1] - s * x + c * z]
    }
    const placed = f.position.every((v,i) => v === position[i]) ? f : { ...f, position }
    if (!fits(placed) || !fits(host)) throw new Error('叠放后家具超出可用空间，请调整位置或尺寸')
    return placed
  })
  return next.every((f,i) => f === items[i]) ? items : next
}
