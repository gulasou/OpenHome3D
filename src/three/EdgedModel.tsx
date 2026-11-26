import { useMemo } from 'react'
import * as THREE from 'three'
import { useGLTF, Edges, Outlines } from '@react-three/drei'
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { EDGE, SELECT_EDGE } from '../models/parametric/shared'
import { applyToon, toonGradientMap } from '../lib/toon'
import { fitModelBox } from './modelFit'
import { useWalkthroughLook } from './panoramaState'

/** GLB selection tint (slightly deeper than the parametric SELECT_FILL). */
const GLB_SELECT_FILL = '#c9d9ff'

// One shared toon material instance for every selected GLB mesh in the scene.
// DoubleSide: some source models carry mirrored (negative-scale) transforms —
// single-sided materials would render them inside-out and near-black.
const selectedMaterial = new THREE.MeshToonMaterial({
  color: GLB_SELECT_FILL,
  gradientMap: toonGradientMap(),
  side: THREE.DoubleSide,
})

interface FlatMesh {
  key: string
  geometry: THREE.BufferGeometry
  /** toonified source material (shared cache in lib/toon — never dispose) */
  material: THREE.Material
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  scale: THREE.Vector3
  morphTargetInfluences?: number[]
  morphTargetDictionary?: Record<string, number>
  edgeThreshold: number
  /** geometry too smooth for EdgesGeometry at any sane threshold — use hull outline */
  outlineOnly: boolean
}

// ---------------------------------------------------------------------------
// Adaptive edge threshold: EdgesGeometry only emits lines where the dihedral
// angle exceeds the threshold, so smooth low-poly models (lounge sofas, some
// plants) end up with ZERO outline at 20°. Step the threshold down per
// geometry until a sane number of segments appears (cached per geometry);
// when even 6° yields nothing, the mesh gets an inverted-hull outline.
// ---------------------------------------------------------------------------

const thresholdCache = new Map<string, { edgeThreshold: number; outlineOnly: boolean }>()

function edgeModeFor(geom: THREE.BufferGeometry): { edgeThreshold: number; outlineOnly: boolean } {
  const hit = thresholdCache.get(geom.uuid)
  if (hit) return hit
  const CANDIDATES = [20, 12, 6]
  let chosen = 20
  let lastSegs = 0
  for (let i = 0; i < CANDIDATES.length; i++) {
    const eg = new THREE.EdgesGeometry(geom, CANDIDATES[i])
    const segs = eg.getAttribute('position').count / 2
    eg.dispose()
    lastSegs = segs
    if (segs >= 12) {
      // don't drown dense meshes in a wireframe soup either
      chosen = segs > 8000 && i > 0 ? CANDIDATES[i - 1] : CANDIDATES[i]
      break
    }
    if (i === CANDIDATES.length - 1) chosen = CANDIDATES[i]
  }
  const result = { edgeThreshold: chosen, outlineOnly: lastSegs < 12 }
  thresholdCache.set(geom.uuid, result)
  return result
}

export interface EdgedModelProps {
  /** public URL or object URL of the GLB */
  url: string
  /** registry footprint the model is normalized to (meters, before instance scale) */
  footprint: [number, number]
  selected?: boolean
  /** ceiling-mounted: hang the model below the group origin instead of grounding it */
  hang?: boolean
}

/**
 * GLB rendered in the house cartoon style: the source asset's own flat colors
 * as toon materials, dark edge lines, auto-grounded (min.y = 0, centered on
 * x/z; with `hang`, max.y = 0 instead) and uniformly scaled so its
 * bounding-box footprint fits inside `footprint`.
 *
 * Geometry is shared with the useGLTF cache; only the scene graph is cloned
 * (via SkeletonUtils so skinned meshes survive) and flattened once per model.
 */
export default function EdgedModel({ url, footprint, selected, hang }: EdgedModelProps) {
  const { scene } = useGLTF(url)
  const walking = useWalkthroughLook()

  const { meshes, box, authored } = useMemo(() => {
    const root = skeletonClone(scene)
    root.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(root)
    if (walking) {
      // Render the authored hierarchy so skinning, material groups and all PBR maps stay intact.
      root.traverse(o => {
        const mesh = o as THREE.Mesh
        if (mesh.isMesh) { mesh.castShadow = true; mesh.receiveShadow = true }
      })
      return { meshes: [], box, authored: root }
    }
    applyToon(root)
    const rootInv = root.matrixWorld.clone().invert()
    const meshes: FlatMesh[] = []
    root.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      const rel = new THREE.Matrix4().multiplyMatrices(rootInv, m.matrixWorld)
      const position = new THREE.Vector3()
      const quaternion = new THREE.Quaternion()
      const scale = new THREE.Vector3()
      rel.decompose(position, quaternion, scale)
      meshes.push({
        key: m.uuid,
        geometry: m.geometry,
        material: Array.isArray(m.material) ? m.material[0] : m.material,
        position,
        quaternion,
        scale,
        // Rebuilt meshes need the source shape-key weights, not only its geometry.
        morphTargetInfluences: m.morphTargetInfluences?.slice(),
        morphTargetDictionary: m.morphTargetDictionary ? { ...m.morphTargetDictionary } : undefined,
        ...edgeModeFor(m.geometry),
      })
    })
    return { meshes, box, authored: null }
  }, [scene, walking])

  const { scale: scaleFactor, offset } = useMemo(() => fitModelBox(box, footprint, hang), [box, footprint, hang])

  return (
    <group position={offset} scale={scaleFactor}>
      {authored ? <primitive object={authored} /> : meshes.map((m) => (
        <group key={m.key} position={m.position} quaternion={m.quaternion} scale={m.scale}>
          <mesh geometry={m.geometry} material={selected ? selectedMaterial : m.material}
            morphTargetInfluences={m.morphTargetInfluences} morphTargetDictionary={m.morphTargetDictionary} castShadow receiveShadow>
            {m.outlineOnly ? (
              <Outlines thickness={1} color={selected ? SELECT_EDGE : EDGE} />
            ) : (
              <Edges threshold={m.edgeThreshold} lineWidth={1} color={selected ? SELECT_EDGE : EDGE} />
            )}
          </mesh>
        </group>
      ))}
    </group>
  )
}
