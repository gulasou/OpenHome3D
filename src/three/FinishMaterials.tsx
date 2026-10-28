import type { BufferGeometry, Side } from 'three'
import { WallMaterial } from './WallTexture'

export default function FinishMaterials({ geometry, color, floor = false, side }: { geometry: BufferGeometry; color: string; floor?: boolean; side?: Side }) {
  const rooms = geometry.userData.finishRooms as string[] | undefined
  if (!rooms) return <WallMaterial color={color} floor={floor} side={side} />
  return <>{[undefined, ...rooms].map((roomId, i) => <WallMaterial key={roomId ?? ''} roomId={roomId} attach={`material-${i}`} color={color} floor={floor} side={side} />)}</>
}
