import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import type { TourNode } from '../lib/panorama'
import { GhostButton } from './components'

export default function PanoramaViewer({ node, names, edit, onPick, onVisit, onError }: {
  names: Record<string, string>
  node: TourNode; edit: boolean; onPick: (yaw: number, pitch: number) => void
  onVisit: (id: string) => void; onError: (message: string) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const data = useRef({ node, edit, onPick, onError }); data.current = { node, edit, onPick, onError }
  const engine = useRef<{ draw: () => void; zoom: (delta: number) => void } | null>(null)
  const [projected, setProjected] = useState<{ id: string; target: string; x: number; y: number }[]>([])
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    const element = canvas.current!, host = element.parentElement!
    let alive = true, yaw = 0, pitch = 0, drag: { id: number; x: number; y: number; yaw: number; pitch: number; moved: boolean } | null = null
    setLoading(true); setProjected([])
    let renderer: THREE.WebGLRenderer
    try { renderer = new THREE.WebGLRenderer({ canvas: element, antialias: true }) }
    catch { setLoading(false); data.current.onError('无法创建全景播放器，请检查浏览器的硬件加速设置'); return }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.outputColorSpace = THREE.SRGBColorSpace
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(75, 1, .01, 20)
    // The seam faces +Z, the image centre faces -Z, and inward winding avoids a mirrored panorama.
    const geometry = new THREE.SphereGeometry(10, 64, 32, Math.PI / 2).scale(-1, 1, 1)
    const material = new THREE.MeshBasicMaterial({ color: 'white' })
    scene.add(new THREE.Mesh(geometry, material))
    const direction = (y: number, p: number) => new THREE.Vector3(Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p))
    const draw = () => {
      if (!alive) return
      camera.lookAt(direction(yaw, pitch)); camera.updateMatrixWorld()
      renderer.render(scene, camera)
      const forward = direction(yaw, pitch)
      setProjected(data.current.node.hotspots.flatMap(h => {
        const world = direction(h.yaw, h.pitch)
        if (world.dot(forward) <= 0) return []
        const at = world.project(camera)
        return Math.abs(at.x) < .92 && Math.abs(at.y) < .88 ? [{ id: h.id, target: h.target, x: (at.x + 1) * 50, y: (1 - at.y) * 50 }] : []
      }))
    }
    const zoom = (delta: number) => { camera.fov = Math.max(40, Math.min(100, camera.fov + delta)); camera.updateProjectionMatrix(); draw() }
    engine.current = { draw, zoom }
    const observer = new ResizeObserver(() => {
      const { width, height } = host.getBoundingClientRect()
      renderer.setSize(width, height, false); camera.aspect = width / Math.max(1, height); camera.updateProjectionMatrix(); draw()
    })
    observer.observe(host)
    const texture = new THREE.TextureLoader().load(node.image, loaded => {
      if (!alive) { loaded.dispose(); return }
      loaded.colorSpace = THREE.SRGBColorSpace; material.map = loaded; material.needsUpdate = true
      setLoading(false); draw()
    }, undefined, () => { if (alive) { setLoading(false); data.current.onError('全景图片加载失败') } })
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary || drag) return
      element.focus(); element.setPointerCapture(e.pointerId)
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, yaw, pitch, moved: false }
    }
    const move = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true
      yaw = drag.yaw + (drag.x - e.clientX) * .005
      pitch = Math.max(-1.5, Math.min(1.5, drag.pitch + (e.clientY - drag.y) * .005)); draw()
    }
    const up = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return
      if (!drag.moved && e.type === 'pointerup' && data.current.edit) {
        const rect = element.getBoundingClientRect()
        const ray = new THREE.Vector3((e.clientX - rect.x) / rect.width * 2 - 1, 1 - (e.clientY - rect.y) / rect.height * 2, .5).unproject(camera).normalize()
        data.current.onPick(Math.atan2(ray.x, -ray.z), Math.asin(ray.y))
      }
      drag = null
      if (element.hasPointerCapture(e.pointerId)) element.releasePointerCapture(e.pointerId)
    }
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoom(e.deltaY * .04) }
    const key = (e: KeyboardEvent) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-'].includes(e.key)) return
      e.preventDefault(); e.stopPropagation()
      if (e.key === 'ArrowLeft') yaw -= .15
      if (e.key === 'ArrowRight') yaw += .15
      if (e.key === 'ArrowUp') pitch = Math.min(1.5, pitch + .1)
      if (e.key === 'ArrowDown') pitch = Math.max(-1.5, pitch - .1)
      if (e.key === '+' || e.key === '-') zoom(e.key === '+' ? -5 : 5)
      draw()
    }
    element.addEventListener('pointerdown', down); element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', up); element.addEventListener('pointercancel', up); element.addEventListener('lostpointercapture', up)
    element.addEventListener('wheel', wheel, { passive: false }); element.addEventListener('keydown', key)
    return () => {
      alive = false; engine.current = null; observer.disconnect()
      element.removeEventListener('pointerdown', down); element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerup', up); element.removeEventListener('pointercancel', up); element.removeEventListener('lostpointercapture', up)
      element.removeEventListener('wheel', wheel); element.removeEventListener('keydown', key)
      texture.dispose(); material.dispose(); geometry.dispose(); renderer.dispose()
    }
  }, [node.id, node.image])
  useEffect(() => { engine.current?.draw() }, [node.hotspots])
  return <>
    <div className="tour-viewer">
      <canvas ref={canvas} tabIndex={0} aria-label="360 度全景，拖动或使用方向键环视"/>
      {loading && <p className="tour-loading" role="status">正在加载全景…</p>}
      {projected.map(h => <button key={h.id} className="btn btn-ghost tour-hotspot" style={{ left: `${h.x}%`, top: `${h.y}%` }}
        onClick={() => onVisit(h.target)} aria-label={`前往 ${names[h.target]}`}>{names[h.target]} ↗</button>)}
    </div>
    <div className="btn-row"><GhostButton onClick={() => engine.current?.zoom(-10)}>放大 +</GhostButton><GhostButton onClick={() => engine.current?.zoom(10)}>缩小 −</GhostButton></div>
  </>
}
