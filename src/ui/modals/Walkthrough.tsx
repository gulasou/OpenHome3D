import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../state/store'
import { useUI } from '../uiStore'
import { tourRooms } from '../../lib/panorama'
import { createWalkMap } from '../../lib/walkthrough'
import { beginWalkthrough, type WalkController, type WalkStatus } from '../../three/runtime'
import PlanDialog from '../PlanDialog'
import { GhostButton } from '../components'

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
  return <PlanDialog title="自由漫游 Walk through" label="自由漫游" onDismiss={close} className="tour-dialog walk-dialog"
    actions={<>
      <GhostButton disabled={busy || failed} onClick={() => controller.current?.stop()}>停止移动<span className="walk-details"> Stop</span></GhostButton>
      <GhostButton disabled={busy || failed} onClick={() => controller.current?.zoom(-10)}>放大 +</GhostButton>
      <GhostButton disabled={busy || failed} onClick={() => controller.current?.zoom(10)}>缩小 −</GhostButton>
      <GhostButton onClick={close}>退出漫游<span className="walk-details"> Close</span></GhostButton>
    </>}>
    <div className="walk-controls">
      <label>楼层 Floor<select aria-label="漫游楼层" value={level} onChange={e => {
        const next = rooms.find(r => r.levelId === e.target.value)!
        setLevel(next.levelId); setRoomId(next.room.id); setEntry({ roomId: next.room.id, attempt: 0 })
      }}>{floors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>房间 Room<select aria-label="漫游目标房间" value={roomId} onChange={e => setRoomId(e.target.value)}>
        {rooms.filter(r => r.levelId === level).map(r => <option key={r.room.id} value={r.room.id}>{r.room.name}</option>)}
      </select></label>
      <GhostButton disabled={busy || !roomId} onClick={() => failed ? setEntry({ roomId, attempt: entry.attempt + 1 }) : controller.current?.goToRoom(roomId)}>{failed ? '重试' : <>前往房间<span className="walk-details"> Go</span></>}</GhostButton>
    </div>
    <p className="hint walk-help">轻点地面移动，拖动环顾，双指、滚轮或按钮缩放。<span className="walk-details">视线高 1.6 米；门扇在漫游中临时打开。跨楼层请使用选择器。</span></p>
    <div className="tour-viewer walk-viewer">
      <canvas ref={canvas} tabIndex={0} aria-label="自由漫游画面：点击地面移动，拖动或方向键环顾，双指缩放，空格停止" />
      {busy && <span className="tour-loading">加载中…</span>}
    </div>
    <p role={failed ? 'alert' : 'status'} className="walk-status">{status.room && `${status.room} · `}{status.message}</p>
  </PlanDialog>
}
