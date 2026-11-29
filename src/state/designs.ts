import type { HGState } from './store'

export const DESIGN_KEYS = ['home', 'seed', 'extras', 'furniture', 'wallHeight', 'wallMaterial', 'wallColor', 'floorColor', 'wallTexture', 'floorTexture', 'ceilingTexture', 'roomFinishes', 'utilityRoutes'] as const
export type DesignScene = Pick<HGState, typeof DESIGN_KEYS[number]>
export interface DesignVariant { id: string; name: string; scene: DesignScene }

export function designScene(state: DesignScene): DesignScene {
  return Object.fromEntries(DESIGN_KEYS.map(key => [key, key === 'wallMaterial' ? state[key] ?? 'toon' : key === 'ceilingTexture' ? state[key] ?? null : state[key]])) as DesignScene
}

/** The open scene is authoritative; inactive variants retain immutable edit snapshots. */
export function currentDesigns(state: DesignScene & { designs: DesignVariant[]; activeDesignId: string | null }): DesignVariant[] {
  return state.designs.map(design => design.id === state.activeDesignId ? { ...design, scene: designScene(state) } : design)
}
