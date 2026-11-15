import { Suspense, useMemo } from 'react'
import { Canvas } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { PARAMETRIC_COMPONENTS } from '../models/parametric'
import type { ModelDef } from '../models/registry'
import EdgedModel from './EdgedModel'
import FurnitureDimensions from './FurnitureDimensions'
import { useUploadUrl } from './uploadUrl'

/** Longest preview side in scene units; the dialog reports the real metres. */
const PREVIEW_BOX = 1.5

function UploadContent({ modelId, footprint }: { modelId: string; footprint: [number, number] }) {
  const url = useUploadUrl(modelId)
  return url ? <EdgedModel url={url} footprint={footprint} /> : null
}

function Content({ def, params }: { def: ModelDef; params: Record<string, number | boolean> }) {
  if (def.kind === 'parametric') {
    const Comp = PARAMETRIC_COMPONENTS[def.id]
    return Comp ? <Comp params={params} /> : null
  }
  if (def.kind === 'glb' && def.file) return <EdgedModel url={def.file} footprint={def.footprint} />
  if (def.kind === 'upload') return <UploadContent modelId={def.id} footprint={def.footprint} />
  return null
}

function Scene({ def, params, shown }: { def: ModelDef; params: Record<string, number | boolean>; shown: [number, number, number] }) {
  return <>
    <hemisphereLight args={['#fff9ee', '#b9aec4', 1.5]} />
    <directionalLight position={[3, 5, 2]} intensity={2} color="#fff2df" />
    <Suspense fallback={null}>
      <FurnitureDimensions dimensions={shown} revision={def.id}>
        <Content def={def} params={params} />
      </FurnitureDimensions>
    </Suspense>
    <mesh rotation-x={-Math.PI / 2} position-y={-0.003}>
      <circleGeometry args={[PREVIEW_BOX * 1.1, 48]} />
      <meshBasicMaterial color="#e9ddc8" transparent opacity={0.7} />
    </mesh>
    <OrbitControls makeDefault enablePan={false} minDistance={1.2} maxDistance={7} target={[0, PREVIEW_BOX * 0.4, 0]} />
  </>
}

/**
 * Live model preview for the add-size dialog. The longest side is normalised to
 * PREVIEW_BOX so the shape follows the entered width/height/depth while staying
 * framed; the absolute size is shown by the dialog fields.
 */
export default function FurniturePreview({ def, params, dimensions }: {
  def: ModelDef
  params: Record<string, number | boolean>
  dimensions: [number, number, number]
}) {
  const shown = useMemo<[number, number, number]>(() => {
    const max = Math.max(dimensions[0], dimensions[1], dimensions[2], 1e-6)
    return dimensions.map((value) => value / max * PREVIEW_BOX) as [number, number, number]
  }, [dimensions])
  return (
    <div className="furniture-preview">
      <div className="furniture-preview-canvas" aria-label="模型尺寸预览 Model size preview">
        <Canvas dpr={1} frameloop="demand" camera={{ fov: 30, position: [2.3, 1.7, 2.9], near: 0.01, far: 50 }}
          gl={{ antialias: true, alpha: true }} style={{ background: 'transparent' }}>
          <Scene def={def} params={params} shown={shown} />
        </Canvas>
      </div>
      <p className="caption">预览按比例缩放显示，拖动可旋转 · Scaled preview; drag to orbit</p>
    </div>
  )
}
