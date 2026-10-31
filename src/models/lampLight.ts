import { getModel, type FurnitureInstance } from './registry'
import { isWallColor } from './palette'
export const DEFAULT_LAMP_LIGHT = { enabled: true, intensity: 40, color: '#FFE2B5' }
export const supportsLampLight = (id: string) => {
  const def = getModel(id)
  return !!def && def.type === 'LIGHTING' && def.kind !== 'upload' && !id.includes('ceiling-fan')
}
export function validLampLight(value: unknown): value is NonNullable<FurnitureInstance['light']> {
  const light = value as FurnitureInstance['light']
  return !!light && typeof light.enabled === 'boolean' && Number.isFinite(light.intensity)
    && light.intensity >= 0 && light.intensity <= 150 && isWallColor(light.color)
}
export function lampEmitter(item: FurnitureInstance): [number, number, number] {
  const def = getModel(item.modelId)!
  if (item.modelId === 'builtin:pendant') return [0, -Number(item.params.Drop ?? .7) - .02, 0]
  if (item.modelId === 'builtin:floor-lamp') return [0, Number(item.params.Height ?? 1.6) - (item.params.Cone ? .2 : .24) - .02, .06]
  if (item.modelId === 'builtin:table-lamp') return [0, Number(item.params.Height ?? .4) - (item.params.Cone ? .13 : .15) - .02, .04]
  // Library assets expose bounds only; approximate the shade position from their measured height.
  if (item.wallMount || def.id.endsWith('lamp-wall')) return [0, (def.height ?? .3) / 2, def.footprint[1] / 2 + .03]
  return [0, def.mount === 'ceiling' ? -(def.height ?? .3) - .02 : (def.height ?? 1) * .7, def.mount === 'ceiling' ? 0 : def.footprint[1] * .2]
}
