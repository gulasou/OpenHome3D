import { useEffect, useState } from 'react'
import { useThree } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { useWallMountDraft } from '../state/wallMountDraft'
import { useUI } from '../ui/uiStore'
import { furnitureSize, mountAt, mountSurfaces, resolveWallFurniture, surfacePoint } from '../gen/wallMount'
import type { FurnitureInstance } from '../models/registry'
import FurnitureItem from './FurnitureItem'

export default function WallMountEditor() {
  const target = useWallMountDraft(s => s.target), get = useThree(s => s.get)
  const [preview, setPreview] = useState<{ item: FurnitureInstance; valid: boolean } | null>(null)
  const [message, setMessage] = useState('移动鼠标到墙面，点击安装；Esc 取消')
  useEffect(() => {
    setPreview(null); setMessage('移动鼠标到墙面，点击安装；Esc 取消')
    if (!target) return
    const state = useStore.getState(), item = state.furniture.find(f => f.id === target.id), room = item && state.home.rooms.find(r => r.id === item.roomId)
    if (!item || !room) { useWallMountDraft.getState().stop(); return }
    const canvas = get().gl.domElement, controls = get().controls as { enabled: boolean } | null, enabled = controls?.enabled
    if (controls) controls.enabled = false
    const ray = new THREE.Raycaster(), hit = new THREE.Vector3()
    let pending: FurnitureInstance | null = null, down: [number, number] | null = null
    const update = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      ray.setFromCamera(new THREE.Vector2((e.clientX - rect.left) / rect.width * 2 - 1, 1 - (e.clientY - rect.top) / rect.height * 2), get().camera)
      let nearest = Infinity
      pending = null
      let display: typeof preview = null, reason = '请指向所属房间的墙面'
      const s = useStore.getState()
      for (const surface of mountSurfaces(s.home, item.roomId, s.wallHeight)) {
        const normal = new THREE.Vector3(surface.normal[0], 0, surface.normal[1])
        if (normal.dot(ray.ray.direction) >= 0) continue
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, new THREE.Vector3(surface.origin[0], 0, surface.origin[1]))
        if (!ray.ray.intersectPlane(plane, hit)) continue
        const mount = mountAt(surface, item, hit.toArray() as [number, number, number]), distance = hit.distanceTo(ray.ray.origin)
        if (distance >= nearest || mount.offset < surface.from || mount.offset > surface.to || hit.y < 0 || hit.y > surface.height) continue
        nearest = distance
        const candidate: FurnitureInstance = { ...item, id: target.copy ? '__mount-preview__' : item.id, wallMount: mount }
        const center = surfacePoint(surface, mount.offset, .01 + furnitureSize(candidate)[2] / 2)
        candidate.position = [center[0] - room.rect.x, center[1] - room.rect.z]; candidate.rotationY = Math.atan2(surface.normal[0], surface.normal[1])
        try {
          const all = target.copy ? [...s.furniture, candidate] : s.furniture.map(f => f.id === item.id ? candidate : f)
          pending = resolveWallFurniture(s.home, all, s.wallHeight).find(f => f.id === candidate.id)!
          display = { item: pending, valid: true }; reason = '点击安装；Esc 取消'
        } catch (error) { pending = null; display = { item: candidate, valid: false }; reason = error instanceof Error ? error.message : '此处不能安装' }
      }
      setPreview(display); setMessage(reason)
    }
    const onDown = (e: PointerEvent) => { if (e.button === 0) { e.stopImmediatePropagation(); down = [e.clientX, e.clientY]; update(e) } }
    const onMove = (e: PointerEvent) => { e.stopImmediatePropagation(); update(e) }
    const onUp = (e: PointerEvent) => {
      if (e.button !== 0) return
      e.stopImmediatePropagation()
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) {
        update(e)
        if (pending?.wallMount && useStore.getState().mountFurniture(item.id, pending.wallMount, target.copy)) useWallMountDraft.getState().stop()
      }
      down = null; useStore.getState().endEdit()
    }
    const blockClick = (e: MouseEvent) => e.stopImmediatePropagation()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); useWallMountDraft.getState().stop() } }
    canvas.addEventListener('pointerdown', onDown, true); canvas.addEventListener('pointermove', onMove, true); canvas.addEventListener('pointerup', onUp, true); canvas.addEventListener('click', blockClick, true)
    window.addEventListener('keydown', onKey, true)
    const unsubscribe = useStore.subscribe(s => { if (s.home !== state.home || s.selectedId !== item.id || !s.furniture.some(f => f.id === item.id)) useWallMountDraft.getState().stop() })
    const unsubscribeUI = useUI.subscribe(s => { if (s.activeModal) useWallMountDraft.getState().stop() })
    return () => {
      canvas.removeEventListener('pointerdown', onDown, true); canvas.removeEventListener('pointermove', onMove, true); canvas.removeEventListener('pointerup', onUp, true); canvas.removeEventListener('click', blockClick, true)
      window.removeEventListener('keydown', onKey, true); unsubscribe(); unsubscribeUI(); useStore.getState().endEdit()
      if (controls) controls.enabled = enabled ?? true
    }
  }, [target, get])
  if (!target) return null
  const room = preview && useStore.getState().home.rooms.find(r => r.id === preview.item.roomId)
  return <group>
    <Html fullscreen style={{ pointerEvents: 'none' }}><div className="wall-mount-message" role="status">{message}</div></Html>
    {preview && room && <group position={[room.rect.x, 0, room.rect.z]}>
      {preview.valid && <FurnitureItem instance={{ ...preview.item, id: '__mount-preview__' }} roomOffset={[room.rect.x, room.rect.z]} capture />}
      <mesh position={[preview.item.position[0], preview.item.wallMount!.bottom + furnitureSize(preview.item)[1] / 2, preview.item.position[1]]} rotation-y={preview.item.rotationY} raycast={() => {}}>
        <boxGeometry args={furnitureSize(preview.item)} /><meshBasicMaterial color={preview.valid ? '#7fb069' : '#e07a5f'} wireframe depthTest={false} />
      </mesh>
    </group>}
  </group>
}
