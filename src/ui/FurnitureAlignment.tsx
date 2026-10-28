import { useState } from 'react'
import { useStore, type FurnitureAlignment as Alignment } from '../state/store'
import type { FurnitureInstance } from '../models/registry'

const actions: [Alignment, string][] = [
  ['left', '左边对齐'], ['centerX', '左右居中'], ['right', '右边对齐'],
  ['top', '上边对齐'], ['centerZ', '上下居中'], ['bottom', '下边对齐'],
]

export default function FurnitureAlignment({ inst }: { inst: FurnitureInstance }) {
  const furniture = useStore(s => s.furniture)
  const [targetId, setTargetId] = useState('')
  const targets = furniture.filter(f => f.id !== inst.id && f.roomId === inst.roomId && !f.wallMount)
  const target = targets.some(f => f.id === targetId) ? targetId : ''
  return <div className="furniture-alignment">
    <label className="lbl">对齐参照 Align to
      <select className="input" aria-label="家具对齐参照" value={target} onChange={e => setTargetId(e.target.value)}>
        <option value="">所属房间（居中）Room</option>
        {targets.map((f, i) => <option key={f.id} value={f.id}>{f.label} · {i + 1}</option>)}
      </select>
    </label>
    <div className="alignment-actions">
      {actions.filter(([mode]) => target || mode === 'centerX' || mode === 'centerZ').map(([mode, label]) =>
        <button type="button" className="btn btn-ghost" key={mode} data-align={mode}
          onClick={() => useStore.getState().alignFurniture(inst.id, target || null, mode)}>{label}</button>)}
    </div>
    <p className="caption">方向以户型俯视图为准。仅移动选中家具，保留角度与尺寸；位置不合法时保持原位。</p>
  </div>
}
