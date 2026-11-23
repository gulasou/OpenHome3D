import { useEffect, useState } from 'react'
import { useStore, type PlanTab } from '../state/store'
import { ROOM_TYPES } from '../gen/roomTypes'
import { useUI } from './uiStore'
import SelectionPanel from './SelectionPanel'
import DesignVariants from './DesignVariants'
import HomeTab from './HomeTab'
import ProjectFiles from './ProjectFiles'
import AccountMenu from './AccountMenu'
import OperationsLinks from './OperationsLinks'
import { CLOUD_ACCOUNT } from '../lib/auth'
import { GhostButton, NumberInput, PrimaryButton, Section, SegmentedTabs, Slider } from './components'

const PLAN_TABS: { value: PlanTab; label: string }[] = [
  { value: 'home', label: '整宅 Home' },
  { value: 'room', label: '房间 Room' },
]

/** 房间 Room tab: edits the ACTIVE room's contents (structure/openings live in the Home tab). */
function RoomTab() {
  const architecture = useStore(s=>s.home.architecture)
  const room = useStore((s) => s.home.rooms.find((r) => r.id === s.activeRoomId) ?? s.home.rooms[0])
  const setRoomType = useStore((s) => s.setRoomType)
  const setRoomRect = useStore((s) => s.setRoomRect)
  const setPlanTab = useStore((s) => s.setPlanTab)
  const newRoom = useStore((s) => s.newRoom)
  const [confirmNew, setConfirmNew] = useState(false)
  const reshuffleFurniture = useStore((s) => s.reshuffleFurniture)
  const wallHeight = useStore((s) => s.wallHeight)
  const setRoomPartition = useStore((s) => s.setRoomPartition)

  const partitionHeight = room.partitionHeight
  const partitionUnit =
    partitionHeight === 0 ? '无 none' : partitionHeight === wallHeight ? '通高 full' : 'm'

  if (architecture) return <>
    <p className="caption">{room.name} · 精确轮廓 Precision outline</p>
    <p className="caption">结构参数请在整宅面板编辑；家具可直接选择、移动和替换。Edit structure in Home; select furniture to move or replace.</p>
    <div className="btn-row"><GhostButton onClick={()=>setPlanTab('home')}>结构参数 Structure</GhostButton><GhostButton onClick={()=>reshuffleFurniture()}>换一换 Shuffle</GhostButton></div>
  </>

  return (
    <>
      {/* label + link already fill the row, so the value wraps to its own line:
          the name ellipsizes (title tooltip) and the link stays whole */}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <span className="row-label">当前房间 Room</span>
        <span
          className="row-value"
          style={{ flex: '1 1 100%', minWidth: 0, justifyContent: 'space-between' }}
        >
          <span
            title={room.name}
            style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {room.name}
          </span>
          <button type="button" className="link-btn" onClick={() => setPlanTab('home')}>
            在整宅中编辑 Edit in Home
          </button>
        </span>
      </div>
      <div className="row">
        <span className="row-label">房间类型 Room type</span>
        <span className="row-value" style={{ flex: 1, maxWidth: 132 }}>
          <select
            className="input"
            value={room.type}
            onChange={(e) => setRoomType(e.target.value)}
          >
            {ROOM_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </span>
      </div>
      <NumberInput
        label="面宽 Width"
        value={room.rect.w}
        min={1.5}
        max={12}
        step={0.05}
        unit="m"
        onCommit={(v) => setRoomRect(room.id, { ...room.rect, w: v })}
      />
      <NumberInput
        label="进深 Depth"
        value={room.rect.d}
        min={1.5}
        max={12}
        step={0.05}
        unit="m"
        onCommit={(v) => setRoomRect(room.id, { ...room.rect, d: v })}
      />
      <NumberInput
        label="隔墙 Partition"
        value={partitionHeight}
        min={0}
        max={5}
        step={0.05}
        unit={partitionUnit}
        onCommit={(v) => setRoomPartition(v)}
      />
      <div className="btn-row">
        <GhostButton onClick={() => setConfirmNew(true)}>新建方案 New plan</GhostButton>
        <GhostButton onClick={() => reshuffleFurniture()}>换一换 Shuffle</GhostButton>
      </div>
      {confirmNew && (
        <div>
          <p className="caption">将替换整宅、家具及全部装修对比方案，可撤销。<br />Replace the entire project and all designs. Undo is available.</p>
          <div className="btn-row">
            <PrimaryButton onClick={() => { newRoom(); setConfirmNew(false) }}>确认覆盖 Confirm replace</PrimaryButton>
            <GhostButton onClick={() => setConfirmNew(false)}>取消 Cancel</GhostButton>
          </div>
        </div>
      )}
    </>
  )
}

export default function Sidebar() {
  const collapsed = useUI((s) => s.collapsed)
  const openModal = useUI((s) => s.openModal)
  const pushToast = useUI((s) => s.pushToast)
  const selectedId = useStore((s) => s.selectedId)
  const planTab = useStore((s) => s.planTab)
  const setPlanTab = useStore((s) => s.setPlanTab)

  const extras = useStore((s) => s.extras)
  const setExtras = useStore((s) => s.setExtras)

  const structureNotice = useStore(s => s.structureNotice)
  const dismissStructureNotice = useStore(s => s.dismissStructureNotice)
  useEffect(() => {
    if (!structureNotice) return
    pushToast(structureNotice)
    dismissStructureNotice()
  }, [structureNotice, pushToast, dismissStructureNotice])

  return (
    <aside className={`sidebar${collapsed ? ' collapsed' : ''}`}>
      <div className="sidebar-inner">
        <div className="sb-header">
          <img className="sb-logo" src={`${import.meta.env?.BASE_URL ?? '/'}brand/logo-header.webp`} alt="家居生成器 logo" />
          <span className="sb-title">家居生成器</span>
          <span className="sb-axo">Cartoon</span>
        </div>

        <DesignVariants />
        {selectedId && <SelectionPanel />}

        <Section title="方案 Plan" collapsible>
          <div style={{ marginBottom: 10 }}>
            <SegmentedTabs options={PLAN_TABS} value={planTab} onChange={setPlanTab} />
          </div>
          {planTab === 'room' && <RoomTab />}
          {planTab === 'home' && <HomeTab />}
        </Section>

        <Section title="家具 Furniture" collapsible>
          <Slider
            label="装饰密度 Extras"
            value={extras}
            min={0}
            max={100}
            step={1}
            display={`${extras}%`}
            onChange={setExtras}
          />
          <div className="btn-row">
            <GhostButton onClick={() => openModal({ kind: 'add' })}>+ 添加家具 Add furniture</GhostButton>
          </div>
        </Section>

        <AccountMenu />

        <ProjectFiles />

        {CLOUD_ACCOUNT ? <OperationsLinks/> : <a
          className="link-btn sb-feedback"
          href="https://github.com/yuyou-dev/OpenHome3D/issues/new/choose"
          target="_blank"
          rel="noopener noreferrer"
        >
          反馈 Feedback ↗
        </a>}
      </div>
    </aside>
  )
}
