import { useState } from 'react'
import { useStore } from '../state/store'
import { SHELL } from '../models/palette'
import WallTextureControl from './WallTextureControl'

export default function RoomFinishControl() {
  const [scope, setScope] = useState('')
  const home = useStore(s => s.home)
  const roomId = home.rooms.some(r => r.id === scope) ? scope : ''
  const finishes = useStore(s => s.roomFinishes)
  const wallColor = useStore(s => s.wallColor), floorColor = useStore(s => s.floorColor)
  const levels = home.architecture?.levels ?? [{ id: 'base', name: '本层' }]
  return <>
    <label className="finish-scope">应用范围 Apply to
      <select className="input" aria-label="装修应用范围" value={roomId} onChange={e => {
        useStore.getState().endEdit(); setScope(e.target.value)
        if (e.target.value) useStore.getState().selectRoom(e.target.value)
      }}>
        <option value="">整套默认 Whole home</option>
        {levels.map(level => <optgroup key={level.id} label={level.name}>
          {home.rooms.filter(r => !home.architecture || home.architecture.spaces.some(s => s.id === r.id && s.levelId === level.id && ['room', 'balcony'].includes(s.kind)))
            .map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </optgroup>)}
      </select>
    </label>
    {(['wall', 'floor'] as const).map(surface => {
      const field = `${surface}Color` as const, floor = surface === 'floor'
      const color = finishes[roomId]?.[field] ?? (floor ? floorColor : wallColor)
      const setColor = (value: string) => {
        const s = useStore.getState()
        if (roomId) s.setRoomFinish(roomId, { [field]: value })
        else s.setStructure({ [field]: value })
      }
      return <div key={`${roomId}:${surface}`}>
        <label className="wall-color-control">
          {floor ? '地板颜色 Floor color' : '墙体颜色 Wall color'}
          <input type="color" aria-label={floor ? '地板颜色 Floor color' : '墙体颜色 Wall color'} value={color}
            onFocus={() => useStore.getState().beginEdit()} onBlur={() => useStore.getState().endEdit()}
            onChange={e => setColor(e.target.value)} />
        </label>
        <button type="button" className="btn btn-ghost wall-color-reset" onClick={() => setColor(floor ? SHELL.floor : SHELL.wall)}>
          {floor ? '恢复默认地板色 Reset floor' : '恢复默认墙色 Reset'}</button>
        <WallTextureControl floor={floor} roomId={roomId || undefined} />
        {roomId && <button type="button" className="btn btn-ghost wall-color-reset" data-inherit={surface}
          onClick={() => { useStore.getState().endEdit(); useStore.getState().resetRoomFinish(roomId, surface) }}>此{floor ? '地板' : '墙面'}跟随整套默认</button>}
      </div>
    })}
    <div key={`${roomId}:ceiling`}>
      <WallTextureControl ceiling roomId={roomId || undefined} />
      {roomId && <button type="button" className="btn btn-ghost wall-color-reset" data-inherit="ceiling"
        onClick={() => { useStore.getState().endEdit(); useStore.getState().resetRoomFinish(roomId, 'ceiling') }}>此天花板跟随整套默认</button>}
      <span className="hint">进入自由漫游抬头查看；已有全景需重新生成。</span>
    </div>
  </>
}
