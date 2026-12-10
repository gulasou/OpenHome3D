import { useState } from 'react'
import { useStore } from '../state/store'
import PlanDialog from './PlanDialog'
import { GhostButton } from './components'

export default function PlanMinimap({ hardscape }: { hardscape: boolean }) {
  const planTab = useStore((s) => s.planTab)
  const planImageKey = useStore((s) => s.planImageKey)
  const clearPlanImage = useStore((s) => s.clearPlanImage)
  const src = useStore((s) => s.planImageUrl)
  const [zoom, setZoom] = useState(false)

  if ((!hardscape && planTab !== 'home') || !planImageKey || !src) return null
  return (
    <>
      <div className="plan-minimap">
        <button
          type="button"
          className="plan-minimap-img"
          title={hardscape ? '放大核对原图纸' : '放大查看 Enlarge'}
          onClick={() => setZoom(true)}
        >
          <img src={src} alt="户型原图 Original plan" />
          {hardscape && <span>原图纸 · 放大</span>}
        </button>
        {!hardscape && <button
          type="button"
          className="plan-minimap-close"
          title="清除原图 Clear plan image"
          onClick={() => clearPlanImage()}
        >
          ×
        </button>}
      </div>
      {zoom && (
        <PlanDialog title="户型原图 Original plan" label="户型原图 Original plan" onDismiss={() => setZoom(false)}
          actions={<GhostButton onClick={() => setZoom(false)}>关闭 Close</GhostButton>}>
          <img className="plan-dialog-image" src={src} alt="户型原图 Original plan" />
        </PlanDialog>
      )}
    </>
  )
}
