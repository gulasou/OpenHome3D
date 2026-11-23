import { Edges, Outlines, RoundedBox } from '@react-three/drei'
import type { ThreeElements } from '@react-three/fiber'
import type { ReactNode } from 'react'
import { PALETTE } from '../palette'

/** Guide and selection colors for the editor. */
export const EDGE = PALETTE.ink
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

type MeshProps = Omit<ThreeElements['mesh'], 'children' | 'args' | 'ref'>

/**
 * Mesh wrapper with a matte material and blue selection edges.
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
      <meshStandardMaterial color={color ?? PALETTE.cream} roughness={0.8} />
      {selected && <Edges threshold={20} lineWidth={1} color={SELECT_EDGE} />}
    </mesh>
  )
}

/** RoundedBox variant of Edged. args = [width, height, depth].
 *  RoundedBox geometry is fully smooth (ExtrudeGeometry), so it uses the
 *  silhouette outline instead of EdgesGeometry. */
export function Rounded({
  selected,
  color,
  args,
  radius = 0.03,
  smoothness = 4,
  children,
  ...props
}: MeshProps & {
  selected?: boolean
  color?: string
  args: [number, number, number]
  radius?: number
  smoothness?: number
  children?: ReactNode
}) {
  return (
    <RoundedBox args={args} radius={radius} smoothness={smoothness} castShadow receiveShadow {...props}>
      {children}
      <meshStandardMaterial color={color ?? PALETTE.cream} roughness={0.8} />
      {selected && <Outlines thickness={1} color={SELECT_EDGE} />}
    </RoundedBox>
  )
}
