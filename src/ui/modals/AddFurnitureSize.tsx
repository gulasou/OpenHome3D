import { useMemo, useState } from 'react'
import { defaultParams, footprintOf, type ModelDef } from '../../models/registry'
import { polygonArea } from '../../gen/architectureGeometry'
import { roomById } from '../../state/home'
import { useStore } from '../../state/store'
import FurniturePreview from '../../three/FurniturePreview'
import PlanDialog from '../PlanDialog'
import { GhostButton, PrimaryButton } from '../components'

/** Persisted width/height/depth of a fresh instance (metres), matching footprintOf/furnitureSize defaults. */
function defaultSize(def: ModelDef): [number, number, number] {
  const params = defaultParams(def)
  const [w, d] = footprintOf(def, params)
  return [w, typeof params.Height === 'number' ? params.Height : def.height ?? 1, d]
}

const format = (v: number) => String(Math.round(v * 100) / 100)

/** Asks for the size of the piece being added; the store honours the size exactly instead of fitting it. */
export default function AddFurnitureSize({ def, onClose, onAdded }: {
  def: ModelDef
  onClose: () => void
  onAdded: () => void
}) {
  const addFurniture = useStore((s) => s.addFurniture)
  const home = useStore((s) => s.home)
  const activeRoomId = useStore((s) => s.activeRoomId)
  const room = roomById(home, activeRoomId) ?? home.rooms[0]
  const area = home.architecture?.spaces.find((space) => space.id === room?.id)
  const roomArea = area ? polygonArea(area.polygon) : room ? room.rect.w * room.rect.d : 0
  const initial = useMemo(() => defaultSize(def), [def])
  const params = useMemo(() => defaultParams(def), [def])
  const [text, setText] = useState(() => initial.map(format))
  const [error, setError] = useState('')
  const values = text.map(Number)
  const changed = values.some((value, axis) => Math.abs(value - initial[axis]) > 1e-6)
  const valid = values.every((value) => Number.isFinite(value) && value > 0 && value <= 100)
  const previewSize = (valid ? values : initial) as [number, number, number]

  const commit = () => {
    if (!valid) {
      setError('请输入 0.01–100 米之间的宽度、高度和长度 / Enter sizes between 0.01 and 100 m')
      return
    }
    if (addFurniture(def.id, undefined, changed ? values as [number, number, number] : undefined)) onAdded()
    else setError(`此尺寸放不进${room ? `「${room.name}」` : '当前房间'}，请调小长宽高或换一个房间 / This size does not fit this room`)
  }

  return <PlanDialog compact title={`${def.name} · 添加尺寸 Add size`} label="添加家具尺寸" onDismiss={onClose} actions={<>
    <GhostButton onClick={() => { setText(initial.map(format)); setError('') }}>恢复默认 Reset</GhostButton>
    <GhostButton onClick={onClose}>取消 Cancel</GhostButton>
    <PrimaryButton onClick={commit}>添加 Add</PrimaryButton>
  </>}>
    <FurniturePreview def={def} params={params} dimensions={previewSize} />
    {room && <p className="caption">当前房间「{room.name}」· 可用面积约 {roomArea.toFixed(1)} m²</p>}
    {(['宽度 Width', '高度 Height', '长度 Length'] as const).map((label, axis) => (
      <div className="form-row" key={label}>
        <span className="lbl">{label}（米 m）</span>
        <input
          className="input"
          type="number"
          inputMode="decimal"
          min={0.01}
          max={100}
          step={0.05}
          value={text[axis]}
          onChange={(event) => {
            const next = [...text]
            next[axis] = event.target.value
            setText(next)
            setError('')
          }}
          onKeyDown={(event) => { if (event.key === 'Enter') commit() }}
        />
      </div>
    ))}
    <p className="caption">只修改本次添加的尺寸，会改变模型比例；添加后仍可在「选中」面板继续调整。</p>
    {error && <p role="alert">{error}</p>}
  </PlanDialog>
}
