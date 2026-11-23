import { EffectComposer, N8AO } from '@react-three/postprocessing'

/** Contact shadows where furnishings meet the floor and walls. */
export default function Effects() {
  return (
    <EffectComposer>
      <N8AO halfRes quality="performance" aoRadius={0.3} intensity={1.2} color="#57504a" />
    </EffectComposer>
  )
}
