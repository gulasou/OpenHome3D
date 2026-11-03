import type { HomeDef } from './home'
import { isWallColor } from '../models/palette'
import { validWallTexture, type WallTextureRef } from '../lib/wallTexture'

export interface RoomFinish {
  wallColor?: string
  floorColor?: string
  wallTexture?: WallTextureRef | null
  floorTexture?: WallTextureRef | null
  ceilingTexture?: WallTextureRef | null
}
export type RoomFinishes = Record<string, RoomFinish>
export const FINISH_FIELDS = ['wallColor', 'floorColor', 'wallTexture', 'floorTexture', 'ceilingTexture'] as const

export function validateRoomFinishes(value: unknown, home: HomeDef): asserts value is RoomFinishes {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('房间装修数据无效')
  for (const [id, finish] of Object.entries(value)) {
    if (!home.rooms.some(r => r.id === id) || !finish || typeof finish !== 'object' || Array.isArray(finish)
      || Object.keys(finish).some(key => !FINISH_FIELDS.includes(key as typeof FINISH_FIELDS[number]))) throw new Error('房间装修引用无效')
    for (const key of FINISH_FIELDS) {
      const item = finish[key]
      if (item !== undefined && (key.endsWith('Color') ? !isWallColor(item) : item !== null && !validWallTexture(item))) throw new Error('房间颜色或贴图无效')
    }
  }
}

export function finishColors(finishes: RoomFinishes): Record<string, Pick<RoomFinish, 'wallColor' | 'floorColor'>> {
  return Object.fromEntries(Object.entries(finishes).map(([id, f]) => [id, {
    ...(f.wallColor !== undefined ? { wallColor: f.wallColor } : {}),
    ...(f.floorColor !== undefined ? { floorColor: f.floorColor } : {}),
  }]))
}
