import { useCallback, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { Edges } from '@react-three/drei'
import { useStore } from '../state/store'
import { homeAABB, type RoomDef } from '../state/home'
import { clampedDoorways, deriveWalls, WALL_T, type WallSegment } from '../gen/walls'
import { EDGE } from '../models/parametric/shared'
import { SHELL } from '../models/palette'
import { toonGradientMap } from '../lib/toon'
import { WallMaterial } from './WallTexture'
import { wallTextureUV } from './wallTextureUV'
import { useWallMountDraft } from '../state/wallMountDraft'
import { finishGeometry, type FinishSurface } from './finishGeometry'
import FinishMaterials from './FinishMaterials'
import { useWalkthroughLook } from './panoramaState'

const SILL = 0.55
const WIN_TOP = 2.4
const DOOR_H = 2.05
const SLAB_H = 0.15
const SLAB_OVERHANG = 0.25

/** Shell and trim share geometry between the editor and the interior view. */
function WallMesh({
  geometry,
  args,
  position,
  color = SHELL.wall,
  wall = false,
  floor = false,
  finish,
}: {
  geometry?: THREE.BufferGeometry
  args?: [number, number, number]
  position: [number, number, number]
  color?: string
  wall?: boolean
  floor?: boolean
  finish?: FinishSurface
}) {
  const walking = useWalkthroughLook()
  const [w, h, d] = args ?? [], [x, y, z] = position
  const box = useMemo(() => {
    if (w === undefined || h === undefined || d === undefined) return undefined
    const result = new THREE.BoxGeometry(w, h, d)
    return wall || floor ? wallTextureUV(result, [x, y, z]) : result
  }, [w, h, d, wall, floor, x, y, z])
  useEffect(() => () => box?.dispose(), [box])
  const home = useStore(s => s.home), source = geometry ?? box
  const finishKey = JSON.stringify(finish)
  const finished = useMemo(() => source && (floor || finish) ? finishGeometry(source, home, floor ? { floor, offset: [x,y,z] } : finish!) : null,
    [source, home, floor, x, y, z, finishKey])
  useEffect(() => () => finished?.dispose(), [finished])
  return (
    <mesh castShadow receiveShadow geometry={finished ?? source} position={position} userData={{ routeSurface: floor ? 'floor' : wall ? 'wall' : undefined }}>
      {finished ? <FinishMaterials geometry={finished} color={color} floor={floor} />
        : wall || floor ? <WallMaterial color={color} floor={floor} />
        : walking ? <meshStandardMaterial color={color} roughness={0.42} />
        : <meshToonMaterial color={color} gradientMap={toonGradientMap()} />}
      {!walking && <Edges threshold={20} lineWidth={1} color={EDGE} />}
    </mesh>
  )
}

function segLength(seg: WallSegment): number {
  return Math.hypot(seg.to[0] - seg.from[0], seg.to[1] - seg.from[1])
}

/** Windows that pass the size guard, clamped into the segment. */
function clampedWindows(seg: WallSegment, L: number, windowsOn: boolean) {
  if (!windowsOn) return []
  const top = Math.min(WIN_TOP, seg.height - 0.25)
  if (top - SILL < 0.25) return []
  const out: { u: number; w: number; top: number }[] = []
  for (const win of seg.windows) {
    const wl = Math.max(0.02, win.u - win.w / 2)
    const wr = Math.min(L - 0.02, win.u + win.w / 2)
    if (wr - wl < 0.25) continue
    out.push({ u: (wl + wr) / 2, w: wr - wl, top })
  }
  return out
}

/**
 * One wall segment as an extruded shape in its local frame (x = along the
 * wall from `from`, y = up, thickness centered on z = 0). The outline is
 * traced around doorway gaps (they are not interior holes); windows are
 * fully interior rectangular holes.
 */
function segmentGeometry(
  seg: WallSegment,
  doors: ReturnType<typeof clampedDoorways>,
  wins: ReturnType<typeof clampedWindows>,
): THREE.ExtrudeGeometry {
  const L = segLength(seg)
  const s = new THREE.Shape()
  s.moveTo(0, 0)
  for (const d of doors) {
    s.lineTo(d.dl, 0)
    s.lineTo(d.dl, DOOR_H)
    s.lineTo(d.dr, DOOR_H)
    s.lineTo(d.dr, 0)
  }
  s.lineTo(L, 0)
  s.lineTo(L, seg.height)
  s.lineTo(0, seg.height)
  s.closePath()
  for (const win of wins) {
    const h = new THREE.Path()
    h.moveTo(win.u - win.w / 2, SILL)
    h.lineTo(win.u + win.w / 2, SILL)
    h.lineTo(win.u + win.w / 2, win.top)
    h.lineTo(win.u - win.w / 2, win.top)
    h.closePath()
    s.holes.push(h)
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: WALL_T, bevelEnabled: false })
  g.translate(0, 0, -WALL_T / 2)
  const ux = (seg.to[0] - seg.from[0]) / L, uz = (seg.to[1] - seg.from[1]) / L
  return wallTextureUV(g, [seg.from[0] * ux + seg.from[1] * uz, 0, 0])
}

/** Per-room partition (interior half-wall, or full wall with a doorway gap). */
function Partition({ room, wallHeight }: { room: RoomDef; wallHeight: number }) {
  const wallColor = useStore(s => s.wallColor)
  const { w, d } = room.rect
  const partitionHeight = room.partitionHeight
  const partLen = w * 0.4
  const partZ = -d / 2 + d * 0.35
  const partX0 = -w / 2 // flush with the west wall
  const fullPartition = partitionHeight >= wallHeight && partitionHeight > 0
  return (
    <group position={[room.rect.x, 0, room.rect.z + partZ]}>
      {fullPartition ? (
        <>
          <WallMesh
            wall
            finish={{ partitionRoom: room.id }}
            color={wallColor}
            args={[partLen - 0.8 - 0.12, partitionHeight, WALL_T]}
            position={[partX0 + (partLen - 0.8 - 0.12) / 2, partitionHeight / 2, 0]}
          />
          <WallMesh
            wall
            finish={{ partitionRoom: room.id }}
            color={wallColor}
            args={[0.12, partitionHeight, WALL_T]}
            position={[partX0 + partLen - 0.06, partitionHeight / 2, 0]}
          />
          <WallMesh
            wall
            color={wallColor}
            args={[0.8 + 0.12, partitionHeight - DOOR_H, WALL_T]}
            position={[
              partX0 + partLen - (0.8 + 0.12) / 2,
              DOOR_H + (partitionHeight - DOOR_H) / 2,
              0,
            ]}
          />
        </>
      ) : (
        <WallMesh
          wall
          finish={{ partitionRoom: room.id }}
          color={wallColor}
          args={[partLen, partitionHeight, WALL_T]}
          position={[partX0 + partLen / 2, partitionHeight / 2, 0]}
        />
      )}
    </group>
  )
}

/**
 * Whole-home shell: wall segments derived from room adjacency, floor, and
 * per-room partitions. Exterior walls bulge outward and register their
 * normal for cutaway; interior walls are centered on the shared boundary
 * and never hide.
 */
export default function Home({ capture = false, walking = false }: { capture?: boolean; walking?: boolean }) {
  const home = useStore((s) => s.home)
  const wallHeight = useStore((s) => s.wallHeight)
  const wallColor = useStore((s) => s.wallColor)
  const floorColor = useStore((s) => s.floorColor)
  const cutawayWalls = useStore((s) => s.cutawayWalls)
  const mounting = useWallMountDraft(s => !!s.target)
  const floorSlab = useStore((s) => s.floorSlab)
  const windowsOn = useStore((s) => s.windows)
  const doorLeaves = useStore((s) => s.doorLeaves)

  const segments = useMemo(() => deriveWalls(home, wallHeight), [home, wallHeight])
  const aabb = useMemo(() => homeAABB(home), [home])

  // openings are resolved once per segment and shared by geometry + leaves/trim
  const resolved = useMemo(
    () =>
      segments.map((seg) => {
        const L = segLength(seg)
        return {
          seg,
          doors: clampedDoorways(seg, L),
          wins: clampedWindows(seg, L, capture || windowsOn),
        }
      }),
    [segments, windowsOn, capture],
  )

  const geoms = useMemo(
    () => resolved.map(({ seg, doors, wins }) => segmentGeometry(seg, doors, wins)),
    [resolved],
  )
  useEffect(() => () => geoms.forEach((g) => g.dispose()), [geoms])

  // -- cutaway: hide exterior walls whose outward normal faces the camera -----
  const wallRefs = useRef(new Map<string, { obj: THREE.Group; n: THREE.Vector3 }>())
  const registerWall = useCallback(
    (key: string, n: THREE.Vector3, g: THREE.Group | null) => {
      if (g) wallRefs.current.set(key, { obj: g, n })
      else wallRefs.current.delete(key)
    },
    [],
  )
  const camDir = useRef(new THREE.Vector3())
  useFrame(({ camera }) => {
    camera.getWorldDirection(camDir.current)
    wallRefs.current.forEach(({ obj, n }) => {
      // outward normal opposing the view direction → wall stands in front of the camera
      obj.visible = capture || mounting || !cutawayWalls || n.dot(camDir.current) >= -0.05
    })
  })

  return (
    <group>
      {/* floor: one overhanging slab over the home AABB, or a thin plate per room */}
      {floorSlab ? (
        <WallMesh
          color={floorColor}
          floor
          args={[
            aabb.w + 2 * WALL_T + 2 * SLAB_OVERHANG,
            SLAB_H,
            aabb.d + 2 * WALL_T + 2 * SLAB_OVERHANG,
          ]}
          position={[aabb.cx, -SLAB_H / 2, aabb.cz]}
        />
      ) : (
        home.rooms.map((r) => (
          <WallMesh
            key={r.id}
            color={floorColor}
            floor
            args={[r.rect.w, 0.02, r.rect.d]}
            position={[r.rect.x, -0.01, r.rect.z]}
          />
        ))
      )}

      {/* wall segments */}
      {resolved.map(({ seg, doors, wins }, i) => {
        const dx = seg.to[0] - seg.from[0]
        const dz = seg.to[1] - seg.from[1]
        const rotY = Math.atan2(-dz, dx)
        // exterior: wall center plane sits WALL_T/2 outward of the room edge;
        // interior: centered on the shared boundary
        const off = seg.kind === 'ext' && seg.normal ? WALL_T / 2 : 0
        const px = seg.from[0] + (seg.normal?.[0] ?? 0) * off
        const pz = seg.from[1] + (seg.normal?.[1] ?? 0) * off
        return (
          <group
            key={seg.key}
            ref={
              seg.kind === 'ext' && seg.normal
                ? (g) => registerWall(seg.key, new THREE.Vector3(seg.normal![0], 0, seg.normal![1]), g)
                : undefined
            }
            position={[px, 0, pz]}
            rotation-y={rotY}
          >
            <WallMesh wall finish={seg.height === wallHeight ? { wall: { start: seg.from, end: seg.to, thickness: WALL_T } } : undefined}
              geometry={geoms[i]} position={[0, 0, 0]} color={wallColor} />

            {/* door leaves, hinged at the gap start (kind 'open' has no leaf) */}
            {!walking && (capture || doorLeaves) &&
              doors.map((d, j) =>
                d.kind !== 'door' ? null : (
                  <group
                    key={j}
                    position={[d.dl + 0.02, 0, WALL_T / 2]}
                    rotation-y={-Math.PI / 6}
                  >
                    <WallMesh
                      color={SHELL.doorLeaf}
                      args={[d.dr - d.dl - 0.04, DOOR_H - 0.05, 0.04]}
                      position={[(d.dr - d.dl - 0.04) / 2, (DOOR_H - 0.05) / 2, 0]}
                    />
                  </group>
                ),
              )}

            {/* window frames + glass in the wall's local frame; glass gets no
                edges/shadows and hides with its wall via the group ref */}
            {wins.map((win, k) => {
              const h = win.top - SILL
              return (
                <group key={`${win.u}:${k}`} position={[win.u, 0, 0]}
                  userData={walking ? { daylight: { y: SILL + h / 2, area: win.w * h } } : {}}>
                  <WallMesh
                    args={[0.05, h, WALL_T + 0.02]}
                    position={[-(win.w / 2 - 0.025), SILL + h / 2, 0]}
                  />
                  <WallMesh
                    args={[0.05, h, WALL_T + 0.02]}
                    position={[win.w / 2 - 0.025, SILL + h / 2, 0]}
                  />
                  {/* center mullion splits the window into two panes */}
                  <WallMesh args={[0.04, h, WALL_T + 0.02]} position={[0, SILL + h / 2, 0]} />
                  <WallMesh
                    args={[win.w - 0.1, 0.05, WALL_T + 0.02]}
                    position={[0, win.top - 0.025, 0]}
                  />
                  <WallMesh
                    args={[win.w - 0.1, 0.05, WALL_T + 0.04]}
                    position={[0, SILL + 0.025, 0]}
                  />
                  <mesh position={[0, SILL + h / 2, 0]}>
                    <boxGeometry args={[win.w - 0.06, h - 0.06, 0.02]} />
                    <meshStandardMaterial
                      color={SHELL.glass}
                      transparent
                      opacity={walking ? 0.14 : 0.35}
                      roughness={0.1}
                      metalness={0}
                      depthWrite={false}
                    />
                  </mesh>
                </group>
              )
            })}
          </group>
        )
      })}

      {/* per-room partitions */}
      {home.rooms.map(
        (r) =>
          r.partitionHeight > 0 && <Partition key={r.id} room={r} wallHeight={wallHeight} />,
      )}
    </group>
  )
}
