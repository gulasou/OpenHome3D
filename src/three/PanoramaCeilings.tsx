import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { tourRooms } from '../lib/panorama'
import { floorPieces } from '../gen/architectureGeometry'
import { SHELL } from '../models/palette'
import { WallMaterial } from './WallTexture'
import { useWalkthroughLook } from './panoramaState'

export default function PanoramaCeilings({ levelId }: { levelId: string }) {
  const walking = useWalkthroughLook()
  const home = useStore(s => s.home), height = useStore(s => s.wallHeight)
  const rooms = useMemo(() => tourRooms(home, height).filter(r => r.levelId === levelId), [home, height, levelId])
  const geometry = useMemo(() => {
    const holes = home.architecture?.spaces.filter(s => s.levelId === levelId && s.kind === 'void').map(s => s.polygon) ?? []
    const vertices: number[] = [], uvs: number[] = []
    const result = new THREE.BufferGeometry()
    for (const [index, room] of rooms.entries()) {
      const start = vertices.length / 3
      for (const piece of floorPieces(room.polygon, holes)) for (let i = 1; i < piece.length - 1; i++) {
        for (const [x, z] of [piece[0], piece[i], piece[i + 1]]) {
          vertices.push(x, room.height, z); uvs.push(x, z)
        }
      }
      result.addGroup(start, vertices.length / 3 - start, index)
    }
    result.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); result.computeVertexNormals()
    result.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    return result
  }, [home, rooms, levelId])
  useEffect(() => () => geometry.dispose(), [geometry])
  return <mesh name="panorama-ceilings" geometry={geometry} castShadow={walking} receiveShadow>
    {rooms.map((r, i) => <WallMaterial key={r.room.id} attach={`material-${i}`} ceiling roomId={r.room.id} color={walking ? '#f2f1ec' : SHELL.wall} side={THREE.DoubleSide}/>)}
  </mesh>
}
