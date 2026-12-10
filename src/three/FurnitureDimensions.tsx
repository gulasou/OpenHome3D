import { useEffect, useRef, type ReactNode } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'

/** Measure in furniture-local axes, excluding room rotation and selection helpers. */
export function localModelSize(object: THREE.Object3D) {
  const copy = object.clone(true)
  copy.updateMatrixWorld(true)
  return new THREE.Box3().setFromObject(copy).getSize(new THREE.Vector3())
}

export default function FurnitureDimensions({ dimensions, revision, children, onHeight }: {
  dimensions?: [number,number,number]; revision: string; children: ReactNode; onHeight?: (height: number) => void
}) {
  const ref = useRef<THREE.Group>(null), fitted = useRef(false)
  const invalidate = useThree(s => s.invalidate)
  useEffect(() => { fitted.current = false; invalidate() }, [dimensions,revision,invalidate,onHeight])
  useFrame(() => {
    const group = ref.current
    if (!group || fitted.current) return
    if (!dimensions && !onHeight) { group.scale.setScalar(1); fitted.current=true; return }
    const content = group.children[0]
    if (!content) return
    const size = localModelSize(content)
    if (![size.x,size.y,size.z].every(v => v > 0)) return
    if (dimensions) group.scale.set(dimensions[0]/size.x,dimensions[1]/size.y,dimensions[2]/size.z)
    else group.scale.setScalar(1)
    onHeight?.(dimensions?.[1] ?? size.y)
    group.updateMatrixWorld(true);fitted.current=true;invalidate()
  })
  return <group ref={ref}>{children}</group>
}
