import { useMemo } from 'react'
import { Object3D } from 'three'
import { useStore } from '../state/store'
import { homeAABB, homeForRoomLevel } from '../state/home'
import { useUI } from '../ui/uiStore'
import { useWalkthroughLook } from './panoramaState'

/**
 * Toon lighting: warm sky / soft lavender ground hemisphere fill (the lavender
 * bounce gives shadows their pastel purple tint) plus one directional "sun"
 * shining from the window side (-x), high up, casting soft PCF shadows sized
 * to the home.
 */
export default function Lights({ levelId }: { levelId?: string }) {
  const walking = useWalkthroughLook()
  const target = useMemo(() => new Object3D(), [])
  const home = useStore((s) => s.home)
  const activeRoomId = useStore(s=>s.activeRoomId)
  const roomId = levelId ? home.architecture?.spaces.find(s => s.levelId === levelId)?.id ?? activeRoomId : activeRoomId
  const aabb = homeAABB(homeForRoomLevel(home,roomId))
  const extent = Math.max(aabb.w, aabb.d) + 2
  const lighting = useUI(s => s.lighting)
  const angle = lighting.direction * Math.PI / 180
  const x = -(extent + 5), z = extent * .35
  const cx = walking ? aabb.cx : 0, cz = walking ? aabb.cz : 0

  return (
    <>
      <primitive object={target} position={[cx, 0, cz]} />
      <hemisphereLight name="scene-ambient" args={[walking ? '#f1f5ff' : '#FFF6E8', walking ? '#cbbba8' : '#D9C8E8', walking ? lighting.ambient * .78 : lighting.ambient]} />
      <directionalLight
        name="scene-sun"
        target={target}
        position={[cx + x * Math.cos(angle) + z * Math.sin(angle), lighting.height, cz + z * Math.cos(angle) - x * Math.sin(angle)]}
        intensity={lighting.intensity}
        color={lighting.color}
        castShadow={lighting.shadows}
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-extent}
        shadow-camera-right={extent}
        shadow-camera-top={extent}
        shadow-camera-bottom={-extent}
        shadow-camera-near={0.5}
        shadow-camera-far={Math.max(40, Math.hypot(x, lighting.height, z) + extent)}
        shadow-bias={-0.0002}
        shadow-normalBias={walking ? .012 : 0}
        shadow-radius={walking ? 2.4 : 1}
      />
    </>
  )
}
