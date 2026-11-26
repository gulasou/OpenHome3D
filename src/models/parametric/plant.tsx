import { useEffect, useMemo } from 'react'
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute } from 'three'
import { Edged, num, type ParametricProps } from './shared'
import { PALETTE } from '../palette'
import { useWalkthroughLook } from '../../three/panoramaState'

function Foliage() {
  const geometry = useMemo(() => {
    const positions: number[] = [], colors: number[] = [], indices: number[] = []
    for (let leaf = 0; leaf < 15; leaf++) {
      const angle = leaf * 2.4, dx = Math.cos(angle), dz = Math.sin(angle)
      const height = .19 + leaf * .018, reach = .22 - leaf * .009
      const green = new Color(leaf % 3 === 0 ? '#758754' : '#526c42')
      const start = positions.length / 3
      for (let row = 0; row <= 8; row++) {
        const t = row / 8, arch = Math.sin(Math.PI * t)
        const radius = .018 + reach * t, y = t * height + arch * .095
        for (const side of [-1, 0, 1]) {
          const width = side * arch * .031
          positions.push(dx * radius - dz * width, y + (side === 0 ? .011 * arch : 0), dz * radius + dx * width)
          colors.push(green.r, green.g, green.b)
        }
        if (row > 0) {
          const i = start + (row - 1) * 3
          indices.push(i, i + 3, i + 1, i + 1, i + 3, i + 4, i + 1, i + 4, i + 2, i + 2, i + 4, i + 5)
        }
      }
    }
    const leaves = new BufferGeometry()
    leaves.setAttribute('position', new Float32BufferAttribute(positions, 3))
    leaves.setAttribute('color', new Float32BufferAttribute(colors, 3))
    leaves.setIndex(indices); leaves.computeVertexNormals()
    return leaves
  }, [])
  useEffect(() => () => geometry.dispose(), [geometry])
  return <mesh geometry={geometry} castShadow receiveShadow>
    <meshStandardMaterial vertexColors side={DoubleSide} roughness={.54} />
  </mesh>
}

export default function Plant({ params, selected }: ParametricProps) {
  const walking = useWalkthroughLook()
  const size = num(params, 'Size', 0.7)
  const k = size / 0.7 // normalize around the default size
  const potH = 0.26 * k
  const blobs: { p: [number, number, number]; r: number }[] = [
    { p: [0, potH + 0.2 * k, 0], r: 0.19 * k },
    { p: [0.1 * k, potH + 0.32 * k, 0.05 * k], r: 0.14 * k },
    { p: [-0.09 * k, potH + 0.3 * k, -0.06 * k], r: 0.13 * k },
  ]
  return (
    <group>
      <Edged selected={selected} color={PALETTE.terra} position={[0, potH / 2, 0]}>
        <cylinderGeometry args={[0.11 * k, 0.14 * k, potH, 14]} />
      </Edged>
      {walking ? <group position-y={potH} scale={k}>
        <mesh rotation-x={-Math.PI / 2} position-y={.001} receiveShadow>
          <circleGeometry args={[.102, 24]} /><meshStandardMaterial color="#48382b" roughness={1} />
        </mesh>
        <Foliage />
      </group> : blobs.map((b, i) => (
        <Edged key={i} selected={selected} color={PALETTE.green} position={b.p}>
          <icosahedronGeometry args={[b.r, 0]} />
        </Edged>
      ))}
    </group>
  )
}
