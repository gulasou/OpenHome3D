import { Fragment, useLayoutEffect, useRef } from 'react'
import { Html } from '@react-three/drei'
import { InstancedMesh, Object3D, Vector3 } from 'three'
import { useDrawing } from '../state/hardscapeDrawing'
import { useStore } from '../state/store'
import { routeLabelPoint, type UtilityRoute, type UtilityRouteKind, type UtilityRoutePoint } from '../state/utilityRoutes'

const skipPicking = () => {}
const up = new Vector3(0, 1, 0)

export const routeSurfaceOffset = (kind: UtilityRouteKind) => kind === 'water' ? .035 : .078
export const routePosition = ([x, z, height]: UtilityRoutePoint, kind: UtilityRouteKind): [number, number, number] =>
  [x, height || routeSurfaceOffset(kind), z]

export function RouteMesh({ name, kind, points, selected = false }: Pick<UtilityRoute, 'kind' | 'points'> & { name: string; selected?: boolean }) {
  const segments = useRef<InstancedMesh>(null)
  const joints = useRef<InstancedMesh>(null)
  const water = kind === 'water'
  const radius = (water ? .032 : .021) * (selected ? 1.6 : 1)
  const color = water ? '#16789c' : '#bd5136'
  const highlight = selected ? (water ? '#28dafa' : '#ffad39') : '#000000'
  useLayoutEffect(() => {
    const segmentMesh = segments.current!, jointMesh = joints.current!
    const transform = new Object3D(), direction = new Vector3()
    for (let i = 0; i < points.length; i++) {
      const [x, y, z] = routePosition(points[i], kind)
      transform.position.set(x, y, z)
      transform.scale.setScalar(radius)
      transform.updateMatrix()
      jointMesh.setMatrixAt(i, transform.matrix)
      if (i === 0) continue
      const [px, py, pz] = routePosition(points[i - 1], kind)
      direction.set(x - px, y - py, z - pz)
      transform.position.set((x + px) / 2, (y + py) / 2, (z + pz) / 2)
      transform.scale.set(radius, direction.length(), radius)
      transform.quaternion.setFromUnitVectors(up, direction.normalize())
      transform.updateMatrix()
      segmentMesh.setMatrixAt(i - 1, transform.matrix)
    }
    for (const mesh of [segmentMesh, jointMesh]) {
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
    }
  }, [points, kind, radius])
  return <group name={name}>
    <instancedMesh ref={segments} args={[undefined, undefined, points.length - 1]} raycast={skipPicking}>
      <cylinderGeometry args={[1, 1, 1, 10, 1, true]} />
      <meshStandardMaterial color={color} emissive={highlight} roughness={.65} />
    </instancedMesh>
    <instancedMesh ref={joints} args={[undefined, undefined, points.length]} raycast={skipPicking}>
      <sphereGeometry args={[1, 10, 8]} />
      <meshStandardMaterial color={color} emissive={highlight} roughness={.65} />
    </instancedMesh>
  </group>
}

export default function UtilityRoutes({ levelId }: { levelId: string }) {
  const routes = useStore(s => s.utilityRoutes)
  const editingId = useDrawing(s => s?.editingId)
  const selectedId = useDrawing(s => s?.selectedId)
  return <>{routes.filter(r => r.levelId === levelId && r.id !== editingId).map(r =>
    <Fragment key={r.id}>
      <RouteMesh name={`utility-route:${r.id}`} kind={r.kind} points={r.points} selected={r.id === selectedId} />
      {r.label && <Html center position={routePosition(routeLabelPoint(r.points), r.kind)} wrapperClass="hs-anchor" zIndexRange={[4, 1]}>
        <span className="hs-3d-label" data-kind={r.kind}>{r.label}</span>
      </Html>}
    </Fragment>)}</>
}
