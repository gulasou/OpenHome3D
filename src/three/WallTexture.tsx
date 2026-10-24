import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { forgetWallTexture, loadWallTexture } from '../lib/wallTexture'
import { toonGradientMap } from '../lib/toon'

const WallMap = createContext<THREE.Texture | null>(null)
const FloorMap = createContext<THREE.Texture | null>(null)

/** One texture per surface, kept mounted across floor switches and panorama capture. */
export function WallTextureProvider({ children, floor = false }: { children: ReactNode; floor?: boolean }) {
  const ref = useStore(s => floor ? s.floorTexture : s.wallTexture), key = ref?.key ?? null
  const MapContext = floor ? FloorMap : WallMap
  const invalidate = useThree(s => s.invalidate)
  const [loaded, setLoaded] = useState<{ key: string; texture: THREE.Texture<HTMLImageElement> | null; error: string } | null>(null)
  useEffect(() => {
    if (!key) return
    let cancelled = false, texture: THREE.Texture<HTMLImageElement> | null = null
    void loadWallTexture(key).then(({ image }) => {
      if (cancelled) return
      texture = new THREE.Texture(image)
      texture.colorSpace = THREE.SRGBColorSpace
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping
      texture.needsUpdate = true
      setLoaded({ key, texture, error: '' })
    }).catch(error => { if (!cancelled) setLoaded({ key, texture: null, error: error instanceof Error ? error.message : '贴图加载失败' }) })
    return () => { cancelled = true; texture?.dispose(); forgetWallTexture(key) }
  }, [key])
  const current = loaded?.key === key ? loaded : null, texture = current?.texture ?? null
  useLayoutEffect(() => {
    if (texture && ref) {
      texture.repeat.set(1 / ref.widthM, texture.image.naturalWidth / texture.image.naturalHeight / ref.widthM)
      texture.updateMatrix()
    }
    invalidate()
  }, [texture, ref, invalidate])
  return <MapContext.Provider value={texture}>
    <group name={floor ? 'floor-texture-assets' : 'wall-texture-assets'} userData={{ key, ready: !key || !!texture, error: current?.error ?? '' }} />
    {children}
  </MapContext.Provider>
}

export function WallMaterial({ color, floor = false, side = THREE.FrontSide }: { color: string; floor?: boolean; side?: THREE.Side }) {
  const texture = useContext(floor ? FloorMap : WallMap)
  return <meshToonMaterial key={texture?.uuid ?? 'solid'} color={texture ? 'white' : color} map={texture} side={side} gradientMap={toonGradientMap()} />
}
