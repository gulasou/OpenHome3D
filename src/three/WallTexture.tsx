import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { loadWallTexture, type WallTextureRef } from '../lib/wallTexture'
import { toonGradientMap } from '../lib/toon'

type Loaded = Record<string, { texture: THREE.Texture | null; error: string }>
const WallMap = createContext<Loaded>({})
const FloorMap = createContext<Loaded>({})
const CeilingMap = createContext<Loaded>({})
export const textureToken = (ref: WallTextureRef) => `${ref.key}:${ref.widthM}`

/** One texture per surface, kept mounted across floor switches and panorama capture. */
export function WallTextureProvider({ children, floor = false, ceiling = false }: { children: ReactNode; floor?: boolean; ceiling?: boolean }) {
  const field = ceiling ? 'ceilingTexture' : floor ? 'floorTexture' : 'wallTexture'
  const ref = useStore(s => s[field]), key = ref?.key ?? null
  const finishes = useStore(s => s.roomFinishes)
  const signature = JSON.stringify([...new Map([ref, ...Object.values(finishes).map(f => f[field])]
    .flatMap(r => r ? [[textureToken(r), r] as const] : [])).values()].sort((a, b) => textureToken(a).localeCompare(textureToken(b))))
  const refs: WallTextureRef[] = useMemo(() => JSON.parse(signature), [signature])
  const MapContext = ceiling ? CeilingMap : floor ? FloorMap : WallMap
  const invalidate = useThree(s => s.invalidate)
  const [loaded, setLoaded] = useState<Loaded>({})
  useEffect(() => {
    let cancelled = false
    const textures: THREE.Texture[] = []
    setLoaded({})
    for (const r of refs) void loadWallTexture(r.key).then(({ image }) => {
      if (cancelled) return
      const texture = new THREE.Texture(image)
      textures.push(texture)
      texture.colorSpace = THREE.SRGBColorSpace
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping
      texture.repeat.set(1 / r.widthM, image.naturalWidth / image.naturalHeight / r.widthM)
      texture.needsUpdate = true
      setLoaded(s => ({ ...s, [textureToken(r)]: { texture, error: '' } })); invalidate()
    }).catch(error => {
      if (!cancelled) setLoaded(s => ({ ...s, [textureToken(r)]: { texture: null, error: String(error) } }))
    })
    return () => { cancelled = true; textures.forEach(t => t.dispose()) }
  }, [refs, invalidate])
  const current = ref ? loaded[textureToken(ref)] : undefined
  return <MapContext.Provider value={loaded}>
    <group name={ceiling ? 'ceiling-texture-assets' : floor ? 'floor-texture-assets' : 'wall-texture-assets'} userData={{ key, ready: !key || !!current?.texture, error: current?.error ?? '', textures: loaded }} />
    {children}
  </MapContext.Provider>
}

export function WallMaterial({ color, floor = false, ceiling = false, side = THREE.FrontSide, roomId, attach }: { color: string; floor?: boolean; ceiling?: boolean; side?: THREE.Side; roomId?: string; attach?: string }) {
  const field = ceiling ? 'ceilingTexture' : floor ? 'floorTexture' : 'wallTexture', colorField = floor ? 'floorColor' : 'wallColor'
  const finish = useStore(s => roomId ? s.roomFinishes[roomId] : undefined)
  const global = useStore(s => s[field])
  const ref = finish?.[field] === undefined ? global : finish[field]
  const loaded = useContext(ceiling ? CeilingMap : floor ? FloorMap : WallMap)
  const texture = ref ? loaded[textureToken(ref)]?.texture ?? null : null
  return <meshToonMaterial attach={attach} key={texture?.uuid ?? 'solid'} color={texture ? 'white' : ceiling ? color : finish?.[colorField] ?? color} map={texture} side={side} gradientMap={toonGradientMap()} />
}
