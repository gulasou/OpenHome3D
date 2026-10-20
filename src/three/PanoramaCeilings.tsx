import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { tourRooms } from '../lib/panorama'
import { floorPieces } from '../gen/architectureGeometry'
import { SHELL } from '../models/palette'
import { toonGradientMap } from '../lib/toon'

export default function PanoramaCeilings({ levelId }: { levelId: string }) {
  const home = useStore(s => s.home), height = useStore(s => s.wallHeight)
  const geometry = useMemo(() => {
    const holes = home.architecture?.spaces.filter(s => s.levelId === levelId && s.kind === 'void').map(s => s.polygon) ?? []
    const vertices: number[] = []
    for (const room of tourRooms(home, height).filter(r => r.levelId === levelId)) {
      for (const piece of floorPieces(room.polygon, holes)) for (let i = 1; i < piece.length - 1; i++) {
        for (const [x, z] of [piece[0], piece[i], piece[i + 1]]) vertices.push(x, room.height, z)
      }
    }
    const result = new THREE.BufferGeometry()
    result.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); result.computeVertexNormals()
    return result
  }, [home, height, levelId])
  useEffect(() => () => geometry.dispose(), [geometry])
  return <mesh name="panorama-ceilings" geometry={geometry} receiveShadow>
    <meshToonMaterial color={SHELL.wall} gradientMap={toonGradientMap()} side={THREE.DoubleSide}/>
  </mesh>
}
