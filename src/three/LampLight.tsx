import { useMemo } from 'react'
import { Object3D } from 'three'
import type { FurnitureInstance } from '../models/registry'
import { DEFAULT_LAMP_LIGHT, lampEmitter } from '../models/lampLight'
export default function LampLight({ item }: { item: FurnitureInstance }) {
  const target = useMemo(() => new Object3D(), [])
  const light = item.light ?? DEFAULT_LAMP_LIGHT
  const [x, y, z] = lampEmitter(item)
  const wall = !!item.wallMount || item.modelId.endsWith('lamp-wall')
  if (!light.enabled || light.intensity === 0) return null
  return <group>
    <primitive object={target} position={[x, y - (wall ? .3 : 1), z + (wall ? 1 : 0)]} />
    <spotLight name={`lamp-light:${item.id}`} position={[x, y, z]} target={target}
      color={light.color} intensity={light.intensity} distance={6 * item.scale}
      angle={Math.PI / 2.5} penumbra={.6} decay={2} castShadow
      shadow-mapSize={[512, 512]} shadow-camera-near={.02} shadow-bias={-.0002} shadow-normalBias={.02} />
  </group>
}
