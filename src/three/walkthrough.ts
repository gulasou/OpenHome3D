import * as THREE from 'three'
import type { RootState } from '@react-three/fiber'
import type { PlanPoint } from '../state/architecture'
import type { WalkMap } from '../lib/walkthrough'
import { pointInPolygon } from '../gen/architectureGeometry'
import { PALETTE, SHELL } from '../models/palette'
import { usePanoramaCapture } from './panoramaState'
import { waitForPanoramaAssets } from './panoramaCapture'

export type WalkStatus = { phase: 'loading' | 'ready' | 'moving' | 'error'; message: string; room: string }

/** A separate camera/canvas shares scene assets without touching the editor camera or history. */
export function startWalkthrough(root: RootState, canvas: HTMLCanvasElement, map: WalkMap, roomId: string, status: (value: WalkStatus) => void) {
  if (usePanoramaCapture.getState().levelId !== null) throw new Error('请先结束当前全景任务')
  const start = map.start(roomId)
  if (!start) throw new Error('该房间没有足够的站立空间，请选择其他房间或调整家具')
  const levelId = map.rooms.find(r => r.room.id === roomId)!.levelId
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, matchMedia('(pointer:coarse)').matches ? 1.5 : 2))
  renderer.setClearColor(SHELL.wall)
  const original = root.get().gl
  renderer.toneMapping = original.toneMapping; renderer.toneMappingExposure = original.toneMappingExposure
  renderer.outputColorSpace = original.outputColorSpace
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = original.shadowMap.type
  renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true
  const camera = new THREE.PerspectiveCamera(75, 1, .03, 1000)
  camera.position.set(start[0], 1.6, start[1])
  let yaw = 0, pitch = -.18, ready = false, stopped = false, animation = 0, last = performance.now()
  let dirty = true, editorPaused = false
  const editorLoop = root.get().frameloop
  let route: PlanPoint[] = [], index = 0, travelled = 0, total = 0
  let down: { id: number; x: number; y: number; yaw: number; pitch: number; moved: boolean; threshold: number } | null = null
  const pointers = new Map<number, { x: number; y: number }>()
  let pinchDistance: number | null = null
  const fingerDistance = () => { const [a,b] = [...pointers.values()]; return Math.hypot(a.x-b.x,a.y-b.y) }
  const abort = new AbortController(), raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2()
  const direction = new THREE.Vector3(), normal = new THREE.Vector3()
  const overlay = new THREE.Scene()
  const marker = new THREE.Mesh(new THREE.RingGeometry(.13, .21, 32), new THREE.MeshBasicMaterial({ color: PALETTE.blue, side: THREE.DoubleSide }))
  marker.rotation.x = -Math.PI / 2; marker.visible = false; overlay.add(marker)
  const position = (): PlanPoint => [camera.position.x, camera.position.z]
  const roomName = () => map.rooms.find(r => pointInPolygon(position(), r.polygon))?.room.name ?? '门口'
  const report = (phase: WalkStatus['phase'], message: string) => status({ phase, message, room: roomName() })
  const orient = () => { camera.lookAt(direction.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)).add(camera.position)); camera.updateMatrixWorld() }
  orient()
  function move(to: PlanPoint) {
    if (!ready || stopped) return
    const next = map.path(position(), to)
    marker.position.set(to[0], .025, to[1]); marker.visible = true
    dirty = true
    marker.material.color.set(next ? PALETTE.blue : PALETTE.terra)
    if (!next) { report(route.length ? 'moving' : 'ready', '无法到达这里：请检查门洞、家具或通道宽度'); return }
    route = next; index = 1; travelled = 0
    total = route.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - route[i][0], p[1] - route[i][1]), 0)
    report('moving', '正在前往目标，拖动可环顾；点击其他地面可更改目的地')
  }
  const stop = () => { route = []; marker.visible = false; dirty = true; if (ready) report('ready', '已停止；点击地面继续移动') }
  const zoom = (delta: number) => { camera.fov = THREE.MathUtils.clamp(camera.fov + delta, 40, 100); camera.updateProjectionMatrix(); dirty = true }
  function pick(x: number, y: number) {
    const bounds = canvas.getBoundingClientRect()
    ndc.set((x - bounds.left) / bounds.width * 2 - 1, 1 - (y - bounds.top) / bounds.height * 2)
    raycaster.setFromCamera(ndc, camera)
    const scene = root.get().scene.getObjectByName(`panorama-level:${levelId}`)
    if (!scene) return
    const hit = raycaster.intersectObject(scene, true).find(h => {
      if (!(h.object as THREE.Mesh).isMesh) return false
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (!o.visible) return false
      return true
    })
    if (!hit?.face || Math.abs(hit.point.y) > .05 || normal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).y < .8) {
      report(route.length ? 'moving' : 'ready', '请点击可见的地面，墙面和家具不能作为落点'); return
    }
    move([hit.point.x, hit.point.z])
  }
  const onDown = (e: PointerEvent) => {
    if (!ready || e.button !== 0) return
    canvas.focus({ preventScroll: true }); canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, { x:e.clientX, y:e.clientY })
    if (pointers.size > 1) { down = null; pinchDistance = fingerDistance(); return }
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, yaw, pitch, moved: false, threshold: e.pointerType === 'touch' ? 10 : 6 }
  }
  const onMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return
    pointers.set(e.pointerId, { x:e.clientX, y:e.clientY })
    if (pointers.size > 1) {
      const span = fingerDistance()
      if (pinchDistance && span) zoom(camera.fov * (pinchDistance / span - 1))
      pinchDistance = span; return
    }
    if (!down || down.id !== e.pointerId) return
    const dx = e.clientX - down.x, dy = e.clientY - down.y
    down.moved ||= Math.hypot(dx, dy) > down.threshold
    if (down.moved) { yaw = down.yaw - dx * .005; pitch = THREE.MathUtils.clamp(down.pitch + dy * .005, -1.45, 1.45); dirty = true }
  }
  const onUp = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return
    const clicked = down?.id === e.pointerId && !down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= down.threshold
    down = null; pinchDistance = null
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId)
    if (clicked && e.type === 'pointerup') pick(e.clientX, e.clientY)
  }
  const onWheel = (e: WheelEvent) => { e.preventDefault(); zoom(Math.sign(e.deltaY) * 5) }
  const onKey = (e: KeyboardEvent) => {
    if (e.key.startsWith('Arrow')) {
      e.preventDefault()
      dirty = true
      if (e.key === 'ArrowLeft') yaw -= .12
      if (e.key === 'ArrowRight') yaw += .12
      if (e.key === 'ArrowUp') pitch = Math.min(1.45, pitch + .12)
      if (e.key === 'ArrowDown') pitch = Math.max(-1.45, pitch - .12)
    } else if (e.key === ' ') { e.preventDefault(); stop() }
  }
  const resize = () => {
    const { width, height } = canvas.getBoundingClientRect()
    if (width > 0 && height > 0) { renderer.setSize(width, height, false); camera.aspect = width / height; camera.updateProjectionMatrix(); dirty = true }
  }
  const observer = new ResizeObserver(resize); observer.observe(canvas); resize()
  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp); canvas.addEventListener('lostpointercapture', onUp)
  canvas.addEventListener('wheel', onWheel, { passive: false }); canvas.addEventListener('keydown', onKey)
  function dispose() {
    if (stopped) return
    stopped = true; abort.abort(); cancelAnimationFrame(animation); observer.disconnect()
    canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove)
    canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp); canvas.removeEventListener('lostpointercapture', onUp)
    canvas.removeEventListener('wheel', onWheel); canvas.removeEventListener('keydown', onKey)
    marker.geometry.dispose(); marker.material.dispose(); renderer.dispose()
    if (editorPaused) { root.get().setFrameloop(editorLoop); root.get().invalidate() }
    usePanoramaCapture.setState({ levelId: null, error: null, walking: false })
    delete canvas.dataset.walkPosition; delete canvas.dataset.walkMoving; delete canvas.dataset.walkFov; delete canvas.dataset.walkFrames
  }
  function tick(now: number) {
    if (stopped) return
    try {
      if (renderer.getContext().isContextLost()) throw new Error('显卡连接已中断，请关闭后重试')
      if (usePanoramaCapture.getState().error) throw new Error(usePanoramaCapture.getState().error!)
      const delta = Math.min(.05, (now - last) / 1000); last = now
      if (route.length) {
        dirty = true
        // Ease at departure/arrival, while each segment remains inside the validated corridor.
        let budget = delta * Math.min(1.5, .25 + Math.min(travelled, total - travelled) * 2.5)
        while (budget > 0 && index < route.length) {
          const to = route[index], dx = to[0] - camera.position.x, dz = to[1] - camera.position.z, length = Math.hypot(dx, dz)
          const step = Math.min(budget, length)
          if (length > 1e-8) { camera.position.x += dx * step / length; camera.position.z += dz * step / length }
          budget -= step; travelled += step
          if (step >= length) index++
        }
        if (index >= route.length) { route = []; report('ready', '已到达；点击地面继续移动') }
      }
      if (dirty) {
        orient()
        renderer.autoClear = true; renderer.render(root.get().scene, camera)
        renderer.autoClear = false; renderer.render(overlay, camera)
        dirty = false
        if (import.meta.env.DEV) { canvas.dataset.walkPosition = JSON.stringify(position()); canvas.dataset.walkMoving = String(route.length > 0); canvas.dataset.walkFov = String(camera.fov); canvas.dataset.walkFrames = String(Number(canvas.dataset.walkFrames ?? 0) + 1) }
      }
      animation = requestAnimationFrame(tick)
    } catch (error) { report('error', error instanceof Error ? error.message : '漫游显示失败'); dispose() }
  }
  usePanoramaCapture.setState({ levelId, error: null, walking: true })
  report('loading', '正在加载此楼层的模型…')
  void waitForPanoramaAssets(root, levelId, abort.signal).then(() => {
    if (stopped) return
    root.get().setFrameloop('demand'); editorPaused = true
    ready = true; last = performance.now(); report('ready', '点击地面移动，拖动环顾四周'); animation = requestAnimationFrame(tick)
  }).catch(error => { if (!stopped) { report('error', error instanceof Error ? error.message : '模型加载失败'); dispose() } })
  return { dispose, stop, zoom, goToRoom: (id: string) => {
    const to = map.start(id)
    if (to) move(to)
    else report('ready', '该房间没有足够的站立空间')
  } }
}
export type WalkController = ReturnType<typeof startWalkthrough>
