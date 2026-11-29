import { useEffect, useState } from 'react'
import { useThree } from '@react-three/fiber'
import { Line } from '@react-three/drei'
import { Raycaster, Vector2, type Object3D } from 'three'
import { quantize } from '../lib/geom'
import { useDrawing } from '../state/hardscapeDrawing'
import { sameUtilityRoutePoint, utilityFloorBend, type UtilityRoutePoint } from '../state/utilityRoutes'
import { RouteMesh, routePosition, routeSurfaceOffset } from './UtilityRoutes'

export default function HardscapeDrawing() {
  const canvas = useThree(s => s.gl.domElement), camera = useThree(s => s.camera), scene = useThree(s => s.scene)
  const kind = useDrawing(s => s?.kind), points = useDrawing(s => s?.points)
  const editing = useDrawing(s => !!s?.editingId)
  const [cursor, setCursor] = useState<UtilityRoutePoint | null>(null)

  useEffect(() => {
    const ray = new Raycaster(), pointer = new Vector2()
    let press: { id: number; x: number; y: number } | null = null
    const surfacePoint = (e: PointerEvent): UtilityRoutePoint | null => {
      const rect = canvas.getBoundingClientRect()
      pointer.set((e.clientX - rect.left) / rect.width * 2 - 1, 1 - (e.clientY - rect.top) / rect.height * 2)
      ray.setFromCamera(pointer, camera)
      const meshes: Object3D[] = []
      scene.getObjectByName('editor-level')?.traverseVisible(o => { if (o.type === 'Mesh') meshes.push(o) })
      const hit = ray.intersectObjects(meshes, false)[0]
      const drawing = useDrawing.getState()
      if (!hit?.face || !drawing) return null
      const { x, y, z } = hit.point, surface = hit.object.userData.routeSurface
      const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld)
      if (surface === 'floor' && Math.abs(y) < .001 && Math.abs(normal.y) > .99) return [quantize(x), quantize(z)]
      if (surface !== 'wall' || Math.abs(normal.y) > .01) return null
      if (normal.dot(ray.ray.direction) > 0) normal.negate()

      // Snap along the face so the pipe stays flush even on an angled wall.
      const along = -normal.z * x + normal.x * z, shift = quantize(along) - along
      const offset = routeSurfaceOffset(drawing.kind)
      let wx = quantize(x + normal.x * offset - normal.z * shift, .0001)
      let wz = quantize(z + normal.z * offset + normal.x * shift, .0001)
      let height = Math.max(.05, quantize(y))
      const last = drawing.points.at(-1)
      if (last && Math.abs((wx - last[0]) * normal.x + (wz - last[1]) * normal.z) < .001) {
        if (Math.hypot(wx - last[0], wz - last[1]) <= .08) { wx = last[0]; wz = last[1] }
        if (last[2] && Math.abs(height - last[2]) <= .08) height = last[2]
      }
      return [wx, wz, height]
    }
    const down = (e: PointerEvent) => {
      press = e.isPrimary && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null
      setCursor(null)
    }
    const move = (e: PointerEvent) => {
      if (e.buttons) {
        if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press = null
      } else if (useDrawing.getState()?.points.length) {
        const p = surfacePoint(e)
        setCursor(prev => prev && p && sameUtilityRoutePoint(prev, p) ? prev : p)
      }
    }
    const up = (e: PointerEvent) => {
      if (e.button === 0 && press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 4) {
        const p = surfacePoint(e)
        if (p) useDrawing.getState()?.onPoint(p)
      }
      press = null
    }
    const leave = () => { press = null; setCursor(null) }
    const events = new AbortController()
    const options = { signal: events.signal }
    canvas.addEventListener('pointerdown', down, options)
    canvas.addEventListener('pointermove', move, options)
    canvas.addEventListener('pointerup', up, options)
    canvas.addEventListener('pointercancel', leave, options)
    canvas.addEventListener('pointerleave', leave, options)
    return () => events.abort()
  }, [canvas, camera, scene])

  const last = points?.at(-1)
  if (!kind || !points || !last) return null
  const bend = cursor && utilityFloorBend(last, cursor)
  return <>
    <RouteMesh name="hardscape-draft" kind={kind} points={points} selected={editing} />
    {cursor && <Line points={(bend ? [last, bend, cursor] : [last, cursor]).map(p => routePosition(p, kind))}
      color={kind === 'water' ? '#16789c' : '#bd5136'} dashed dashSize={.12} gapSize={.08} lineWidth={2} />}
  </>
}
