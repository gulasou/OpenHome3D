import { Edges, Outlines, RoundedBox } from '@react-three/drei'
import type { ThreeElements } from '@react-three/fiber'
import type { ReactNode } from 'react'
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace } from 'three'
import { toonGradientMap } from '../../lib/toon'
import { useWalkthroughLook } from '../../three/panoramaState'
import { PALETTE } from '../palette'

/** Shared look: flat toon colors with warm dark edges (cel-shaded cartoon). */
export const EDGE = PALETTE.ink
export const SELECT_FILL = '#bcd3ff'
export const SELECT_EDGE = '#2f6bff'

/** Props of every parametric furniture component. */
export interface ParametricProps {
  wallMounted?: boolean
  params: Record<string, number | boolean>
  selected?: boolean
}

/** Read a number param with fallback. */
export function num(
  params: Record<string, number | boolean>,
  key: string,
  fallback: number,
): number {
  const v = params[key]
  return typeof v === 'number' ? v : fallback
}

/** Read a boolean param with fallback. */
export function bool(
  params: Record<string, number | boolean>,
  key: string,
  fallback: boolean,
): boolean {
  const v = params[key]
  return typeof v === 'boolean' ? v : fallback
}

const walkFinishes: Record<string, { color: string; roughness: number; metalness?: number }> = {
  [PALETTE.cream]: { color: '#e4decf', roughness: .66 },
  [PALETTE.wood]: { color: '#bf9a73', roughness: .46 },
  [PALETTE.woodDark]: { color: '#856448', roughness: .5 },
  [PALETTE.coral]: { color: '#ad7b65', roughness: .74 },
  [PALETTE.pink]: { color: '#c2a899', roughness: .8 },
  [PALETTE.yellow]: { color: '#c4ad7b', roughness: .6 },
  [PALETTE.teal]: { color: '#6a8178', roughness: .68 },
  [PALETTE.blue]: { color: '#748797', roughness: .72 },
  [PALETTE.green]: { color: '#66754e', roughness: .66 },
  [PALETTE.terra]: { color: '#ac7156', roughness: .85 },
  [PALETTE.ink]: { color: '#303338', roughness: .34, metalness: .36 },
}

const surfaceTextures: Partial<Record<'wood' | 'fabric', DataTexture>> = {}
function surfaceTexture(surface: 'wood' | 'fabric') {
  const cached = surfaceTextures[surface]
  if (cached) return cached
  const size = 128, pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size * Math.PI * 2, v = y / size * Math.PI * 2
    const bend = .8 * Math.sin(u + Math.sin(v)) + .35 * Math.sin(2 * u + 3 * v)
    const tone = surface === 'wood'
      ? 235 + 7 * Math.cos(6 * v + bend) + 5 * Math.cos(21 * v + 3 * bend + Math.sin(5 * v))
      : 239 + 5 * Math.cos(u * 32) + 5 * Math.cos(v * 32) + 4 * Math.cos(u * 16) * Math.cos(v * 16)
    const i = (y * size + x) * 4
    pixels.fill(Math.round(tone), i, i + 3)
    pixels[i + 3] = 255
  }
  const texture = new DataTexture(pixels, size, size)
  texture.colorSpace = SRGBColorSpace
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.repeat.setScalar(surface === 'wood' ? 1.5 : 7)
  texture.generateMipmaps = true
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.anisotropy = 4
  texture.needsUpdate = true
  surfaceTextures[surface] = texture
  return texture
}

export function Mat({ selected, color = PALETTE.cream, fabric }: { selected?: boolean; color?: string; fabric?: boolean }) {
  if (useWalkthroughLook()) {
    const finish = walkFinishes[color] ?? { color, roughness: .75 }
    const wood = color === PALETTE.wood || color === PALETTE.woodDark
    const map = fabric ? surfaceTexture('fabric') : wood ? surfaceTexture('wood') : null
    return <meshStandardMaterial {...finish} roughness={fabric ? .94 : finish.roughness} map={map}
      bumpMap={map} bumpScale={fabric ? .002 : .0008} />
  }
  return (
    <meshToonMaterial
      color={selected ? SELECT_FILL : color}
      gradientMap={toonGradientMap()}
    />
  )
}

/** Standard dark outline (blue while selected). Place inside a mesh. */
export function EdgeLines({ selected }: { selected?: boolean }) {
  if (useWalkthroughLook()) return null
  return <Edges threshold={20} lineWidth={1} color={selected ? SELECT_EDGE : EDGE} />
}

/**
 * Silhouette outline (1px, blue while selected). For smooth geometry
 * (RoundedBox etc.) where EdgesGeometry finds no hard crease at all — the
 * inverted hull always shows a contour, and seams between adjacent parts
 * still read through the gaps.
 */
export function SilhouetteLines({ selected }: { selected?: boolean }) {
  if (useWalkthroughLook()) return null
  return <Outlines thickness={1} color={selected ? SELECT_EDGE : EDGE} />
}

type MeshProps = Omit<ThreeElements['mesh'], 'children' | 'args' | 'ref'>

/**
 * Mesh wrapper with the standard toon material + edge lines.
 * Pass a geometry element as children:
 *   <Edged color={PALETTE.wood} position={...}><boxGeometry args={[1, 1, 1]} /></Edged>
 */
export function Edged({
  selected,
  color,
  children,
  ...props
}: MeshProps & { selected?: boolean; color?: string; children?: ReactNode }) {
  return (
    <mesh castShadow receiveShadow {...props}>
      {children}
      <Mat selected={selected} color={color} />
      <EdgeLines selected={selected} />
    </mesh>
  )
}

/** RoundedBox variant of Edged. args = [width, height, depth].
 *  RoundedBox geometry is fully smooth (ExtrudeGeometry), so it uses the
 *  silhouette outline instead of EdgesGeometry. */
export function Rounded({
  selected,
  color,
  fabric,
  args,
  radius = 0.03,
  smoothness = 4,
  children,
  ...props
}: MeshProps & {
  selected?: boolean
  color?: string
  fabric?: boolean
  args: [number, number, number]
  radius?: number
  smoothness?: number
  children?: ReactNode
}) {
  return (
    <RoundedBox args={args} radius={radius} smoothness={smoothness} castShadow receiveShadow {...props}>
      {children}
      <Mat selected={selected} color={color} fabric={fabric} />
      <SilhouetteLines selected={selected} />
    </RoundedBox>
  )
}
