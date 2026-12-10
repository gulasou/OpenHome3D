import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { loadWallTexture, type WallTextureRef } from '../lib/wallTexture'
import { toonGradientMap } from '../lib/toon'
import { useWalkthroughLook } from './panoramaState'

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

let brickRelief: THREE.DataTexture | undefined
function brickBumpMap() {
  if (brickRelief) return brickRelief
  const width = 128, height = 64, pixels = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const column = (x + (y < 32 ? 0 : 32)) % 64, row = y % 32
    const edge = Math.min(column, 63 - column, row, 31 - row)
    const offset = (y * width + x) * 4
    pixels.fill(Math.min(255, edge * 85), offset, offset + 3)
    pixels[offset + 3] = 255
  }
  brickRelief = new THREE.DataTexture(pixels, width, height)
  brickRelief.wrapS = brickRelief.wrapT = THREE.RepeatWrapping
  brickRelief.repeat.set(2, 6)
  brickRelief.generateMipmaps = true
  brickRelief.minFilter = THREE.LinearMipmapLinearFilter
  brickRelief.magFilter = THREE.LinearFilter
  brickRelief.needsUpdate = true
  return brickRelief
}

let oak: THREE.DataTexture | undefined
function oakFloor() {
  if (oak) return oak
  // A 2.88 m square in world UVs, with staggered 1.44 × 0.18 m boards.
  const size = 1024, pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / 64), v = y % 64
    for (let x = 0; x < size; x++) {
      const offset = (x + row * 197) % size, u = offset % 512
      const board = row * 2 + Math.floor(offset / 512)
      const grain = v + 3 * Math.sin(u * .012 + board) + 1.5 * Math.sin(u * .025 + v * .13 + board)
      const seam = u === 0 || v === 0
      const tone = 236 + 9 * Math.sin(board * 7.3) + 5 * Math.sin(grain * .49 + board) + 4 * Math.sin(grain * 2.7 + board)
      const i = (y * size + x) * 4
      pixels.fill(seam ? 151 : Math.round(tone), i, i + 3)
      pixels[i + 3] = 255
    }
  }
  oak = new THREE.DataTexture(pixels, size, size)
  oak.colorSpace = THREE.SRGBColorSpace
  oak.wrapS = oak.wrapT = THREE.RepeatWrapping
  oak.repeat.setScalar(1 / 2.88)
  oak.generateMipmaps = true
  oak.minFilter = THREE.LinearMipmapLinearFilter
  oak.magFilter = THREE.LinearFilter
  oak.anisotropy = 8
  oak.needsUpdate = true
  return oak
}

export function WallMaterial({ color, floor = false, ceiling = false, side = THREE.FrontSide, roomId, attach }: { color: string; floor?: boolean; ceiling?: boolean; side?: THREE.Side; roomId?: string; attach?: string }) {
  const walking = useWalkthroughLook()
  const field = ceiling ? 'ceilingTexture' : floor ? 'floorTexture' : 'wallTexture', colorField = floor ? 'floorColor' : 'wallColor'
  const finish = useStore(s => roomId ? s.roomFinishes[roomId] : undefined)
  const global = useStore(s => s[field])
  const wallMaterial = useStore(s => floor || ceiling ? 'toon' : s.wallMaterial)
  const ref = finish?.[field] === undefined ? global : finish[field]
  const loaded = useContext(ceiling ? CeilingMap : floor ? FloorMap : WallMap)
  const texture = ref ? loaded[textureToken(ref)]?.texture ?? null : null
  const preset = floor || ceiling ? 'toon' : finish?.wallMaterial ?? wallMaterial
  const props = { attach, side, color: texture ? 'white' : ceiling ? color : finish?.[colorField] ?? color, map: texture }
  const key = texture?.uuid ?? 'solid'
  if (walking && preset !== 'brick') {
    const planks = floor && !ref && finish?.floorTexture !== null ? oakFloor() : null
    const roughness = preset === 'tile' ? .24 : floor ? .39 : .91
    return <meshStandardMaterial key={key} {...props} map={texture ?? planks} roughness={roughness}
      bumpMap={planks} bumpScale={.002} />
  }
  if (preset === 'tile') return <meshPhongMaterial key={key} {...props} shininess={48} specular="#dddddd" />
  if (preset === 'paint') return <meshLambertMaterial key={key} {...props} />
  if (preset === 'brick') return <meshStandardMaterial key={key} {...props} roughness={1} bumpMap={texture ?? brickBumpMap()} bumpScale={0.008} />
  return <meshToonMaterial key={key} {...props} gradientMap={toonGradientMap()} />
}
