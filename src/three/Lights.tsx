import { useStore } from '../state/store'
import { homeAABB, homeForRoomLevel } from '../state/home'
import { useUI } from '../ui/uiStore'

/**
 * Toon lighting: warm sky / soft lavender ground hemisphere fill (the lavender
 * bounce gives shadows their pastel purple tint) plus one directional "sun"
 * shining from the window side (-x), high up, casting soft PCF shadows sized
 * to the home.
 */
export default function Lights({ levelId }: { levelId?: string }) {
  const home = useStore((s) => s.home)
  const activeRoomId = useStore(s=>s.activeRoomId)
  const roomId = levelId ? home.architecture?.spaces.find(s => s.levelId === levelId)?.id ?? activeRoomId : activeRoomId
  const aabb = homeAABB(homeForRoomLevel(home,roomId))
  const extent = Math.max(aabb.w, aabb.d) + 2
  const lighting = useUI(s => s.lighting)
  const angle = lighting.direction * Math.PI / 180
  const x = -(extent + 5), z = extent * .35

  return (
    <>
      <hemisphereLight name="scene-ambient" args={['#FFF6E8', '#D9C8E8', lighting.ambient]} />
      <directionalLight
        name="scene-sun"
        position={[x * Math.cos(angle) + z * Math.sin(angle), lighting.height, z * Math.cos(angle) - x * Math.sin(angle)]}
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
      />
    </>
  )
}
