import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../state/store'
import { useUI } from '../uiStore'
import { tourRooms } from '../../lib/panorama'
import { createWalkMap } from '../../lib/walkthrough'
import { beginWalkthrough, type WalkController, type WalkStatus } from '../../three/runtime'
import PlanDialog from '../PlanDialog'

export default function Walkthrough() {
  const home = useStore(s => s.home), furniture = useStore(s => s.furniture), height = useStore(s => s.wallHeight)
  const activeRoomId = useStore(s => s.activeRoomId), close = useUI(s => s.closeModal)
  const rooms = useMemo(() => tourRooms(home, height), [home, height])
  const initial = rooms.find(r => r.room.id === activeRoomId) ?? rooms[0]
  const [level, setLevel] = useState(initial?.levelId ?? 'base')
  const [roomId, setRoomId] = useState(initial?.room.id ?? '')
  const [entry, setEntry] = useState({ roomId, attempt: 0 })
  const [status, setStatus] = useState<WalkStatus>({ phase: 'loading', message: '正在准备漫游…', room: '' })
  const canvas = useRef<HTMLCanvasElement>(null), controller = useRef<WalkController | null>(null)
  const floors = [...new Map(rooms.map(r => [r.levelId, r.levelName])).entries()]
  useEffect(() => {
    try {
      const map = createWalkMap(home, furniture, height, level)
      controller.current = beginWalkthrough(canvas.current!, map, entry.roomId, setStatus)
    } catch (error) {
      setStatus({ phase: 'error', message: error instanceof Error ? error.message : '无法进入漫游', room: '' })
    }
    return () => { controller.current?.dispose(); controller.current = null }
  }, [home, furniture, height, level, entry])
  const busy = status.phase === 'loading', failed = status.phase === 'error'
  return <PlanDialog title="自由漫游" label="自由漫游" onDismiss={close} className="walk-dialog"
    actions={<>
    <div className="walk-controls">
      {floors.length > 1 && <label>楼层<select aria-label="漫游楼层" value={level} onChange={e => {
        const next = rooms.find(r => r.levelId === e.target.value)!
        setLevel(next.levelId); setRoomId(next.room.id); setEntry({ roomId: next.room.id, attempt: 0 })
      }}>{floors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>}
      <label>房间<select aria-label="漫游目标房间" value={roomId} onChange={e => setRoomId(e.target.value)}>
        {rooms.filter(r => r.levelId === level).map(r => <option key={r.room.id} value={r.room.id}>{r.room.name}</option>)}
      </select></label>
      <button className="walk-go" disabled={busy || !roomId} onClick={() => failed ? setEntry({ roomId, attempt: entry.attempt + 1 }) : controller.current?.goToRoom(roomId)}>{failed ? '重试' : '前往房间'}</button>
    </div>
    <div className="walk-tools">
      <button disabled={busy || failed} onClick={() => controller.current?.stop()}>停止移动</button>
      <button className="walk-zoom" aria-label="缩小" title="缩小" disabled={busy || failed} onClick={() => controller.current?.zoom(10)}>−</button>
      <button className="walk-zoom" aria-label="放大" title="放大" disabled={busy || failed} onClick={() => controller.current?.zoom(-10)}>+</button>
    </div>
    </>}>
    <div className="tour-viewer walk-viewer">
      <canvas ref={canvas} tabIndex={0} aria-label="自由漫游画面：点击地面移动，拖动或方向键环顾，双指缩放，空格停止" />
    </div>
    <button className="walk-exit" onClick={close}>退出漫游</button>
    <p role={failed ? 'alert' : 'status'} className={`walk-status${busy ? ' tour-loading' : ''}`}>{status.room && <strong>{status.room} · </strong>}{status.message}</p>
  </PlanDialog>
}
