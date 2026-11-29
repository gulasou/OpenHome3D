import { useEffect, useState, type ReactNode } from 'react'
import { requestView, type ViewPreset } from '../three/runtime'
import { useAiTask } from '../state/aiTask'
import { useStore } from '../state/store'
import { useUI } from './uiStore'
import { Checkbox, IconButton } from './components'
import EditHistory from './EditHistory'
import RoomFinishControl from './RoomFinishControl'
import LightingControl from './LightingControl'
import { useWallMountDraft } from '../state/wallMountDraft'

const S = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

/** Tiny isometric cube; the dot marks the corner the view looks from. */
function IsoCube({ dot }: { dot: [number, number] }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" {...S}>
      <path d="M8 2 L14 5.5 L8 9 L2 5.5 Z" />
      <path d="M2 5.5 V10.5 L8 14 V9" />
      <path d="M14 5.5 V10.5 L8 14" />
      <circle cx={dot[0]} cy={dot[1]} r="1.5" fill="currentColor" stroke="none" />
    </svg>
  )
}

function TopIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" {...S}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 2.5 V13.5 M2.5 8 H13.5" />
    </svg>
  )
}

function ResetIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" {...S}>
      <path d="M2.5 8.5 L8 3.5 L13.5 8.5" />
      <path d="M4.5 7.5 V12.5 H11.5 V7.5" />
    </svg>
  )
}

function PanIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" {...S}>
      <path d="M8 1.5 V14.5 M1.5 8 H14.5" />
      <path d="M8 1.5 L6 3.5 M8 1.5 L10 3.5" />
      <path d="M8 14.5 L6 12.5 M8 14.5 L10 12.5" />
      <path d="M1.5 8 L3.5 6 M1.5 8 L3.5 10" />
      <path d="M14.5 8 L12.5 6 M14.5 8 L12.5 10" />
    </svg>
  )
}

function ImageIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" {...S}>
      <rect x="2.5" y="3.5" width="11" height="9" rx="1" />
      <circle cx="5.8" cy="6.6" r="1.1" />
      <path d="M2.5 11 L6 7.8 L8.8 10.4 L10.8 8.6 L13.5 11" />
    </svg>
  )
}

/** 显示 Display popover: shell colour and visibility, straight onto setStructure. */
function DisplayMenu() {
  const [open, setOpen] = useState(false)
  const cutawayWalls = useStore((s) => s.cutawayWalls)
  const windows = useStore((s) => s.windows)
  const floorSlab = useStore((s) => s.floorSlab)
  const doorLeaves = useStore((s) => s.doorLeaves)
  const showFurniture = useStore((s) => s.showFurniture)
  const setStructure = useStore((s) => s.setStructure)
  const hasArchitecture = useStore(s => !!s.home.architecture)
  const repairFloor = useStore(s => s.repairFloor)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); useStore.getState().endEdit() }
  }, [open])

  return (
    <div className="display-menu">
      <button
        type="button"
        className={`btn btn-ghost cam-btn${open ? ' open' : ''}`}
        title="显示 Display"
        onClick={() => setOpen(!open)}
      >
        显示 Display <span className="cam-caret">▾</span>
      </button>
      {open && (
        <>
          <div className="display-backdrop" onClick={() => setOpen(false)} />
          <div className="display-pop">
            <RoomFinishControl />
            <LightingControl />
            <button type="button" className="btn btn-ghost wall-color-reset" disabled={!hasArchitecture}
              title="修补当前楼层最多 20 厘米的墙脚缝隙，保留挑空，可撤销"
              onClick={repairFloor}>修补地板空隙 Repair floor</button>
            <Checkbox
              label="剖切墙体 Cutaway"
              checked={cutawayWalls}
              onChange={(v) => setStructure({ cutawayWalls: v })}
            />
            <Checkbox
              label="窗户 Windows"
              checked={windows}
              onChange={(v) => setStructure({ windows: v })}
            />
            <Checkbox
              label="楼板 Floor slab"
              checked={floorSlab}
              onChange={(v) => setStructure({ floorSlab: v })}
            />
            <Checkbox
              label="门扇 Door leaves"
              checked={doorLeaves}
              onChange={(v) => setStructure({ doorLeaves: v })}
            />
            <Checkbox
              label="显示家具 Show furniture"
              checked={showFurniture}
              onChange={(v) => setStructure({ showFurniture: v })}
            />
          </div>
        </>
      )}
    </div>
  )
}

const VIEWS: { preset: ViewPreset; title: string; icon: ReactNode }[] = [
  { preset: 'iso-ne', title: '等距视角 NE · Isometric NE', icon: <IsoCube dot={[13.4, 4.4]} /> },
  { preset: 'iso-nw', title: '等距视角 NW · Isometric NW', icon: <IsoCube dot={[2.6, 4.4]} /> },
  { preset: 'iso-se', title: '等距视角 SE · Isometric SE', icon: <IsoCube dot={[13.4, 11.6]} /> },
  { preset: 'iso-sw', title: '等距视角 SW · Isometric SW', icon: <IsoCube dot={[2.6, 11.6]} /> },
  { preset: 'top', title: '顶视图 Top view', icon: <TopIcon /> },
  { preset: 'reset', title: '重置视角 Reset view', icon: <ResetIcon /> },
]

function CameraTools() {
  const aiPhase = useAiTask((s) => s.phase)
  const openModal = useUI((s) => s.openModal)
  const projection = useStore((s) => s.projection)
  const setProjection = useStore((s) => s.setProjection)
  const panMode = useUI((s) => s.panMode)
  const togglePanMode = useUI((s) => s.togglePanMode)
  return (
    <>
      {VIEWS.map((v) => (
        <IconButton key={v.preset} title={v.title} onClick={() => requestView(v.preset)}>
          {v.icon}
        </IconButton>
      ))}
      <span className="cam-sep" />
      <IconButton
        title={panMode ? '平移模式:拖动=平移(点击切回旋转) Pan mode on' : '旋转模式:拖动=旋转(点击切到平移) Orbit mode on'}
        className={panMode ? 'active' : undefined}
        onClick={() => togglePanMode()}
      >
        <PanIcon />
      </IconButton>
      <span className="cam-sep" />
      <Checkbox
        label="轴测 ISO"
        checked={projection === 'isometric'}
        onChange={(v) => setProjection(v ? 'isometric' : 'perspective')}
      />
      <span className="cam-sep" />
      <DisplayMenu />
      <button type="button" className="btn btn-ghost cam-btn" onClick={() => openModal({ kind: 'walk' })}>自由漫游 Walk</button>
      <button type="button" className="btn btn-ghost cam-btn" onClick={() => openModal({ kind: 'tour' })}>全景漫游 360°</button>
      <span className="cam-sep" />
      <button
        type="button"
        title="AI 渲染 AI render"
        className="btn btn-ghost cam-btn ai-btn"
        onClick={() => openModal({ kind: 'ai' })}
      >
        <ImageIcon /> {aiPhase === 'preparing' || aiPhase === 'running' || aiPhase === 'saving' ? '渲染中 Rendering…' : aiPhase === 'done' ? 'AI 已完成 Done' : aiPhase === 'error' ? 'AI 出错 Error' : 'AI 渲染'}
      </button>
    </>
  )
}

export default function TopBar() {
  const hardscape = useUI(s => s.hardscape)
  const setHardscape = useUI(s => s.setHardscape)
  const designName = useStore(s => s.designs.find(d => d.id === s.activeDesignId)?.name ?? s.seed)
  return (
    <div className="topbar">
      {hardscape && <div className="hardscape-project"><strong>{hardscape === '3d' ? '3D 硬装空房' : '硬装平面图'}</strong><span>{designName}</span></div>}
      <div className="tb-right">
        <div className="cam-bar">
          {hardscape && <button type="button" className="btn btn-ghost cam-btn hs-switch-view"
            onClick={() => setHardscape(hardscape === '3d' ? 'plan' : '3d')}>
            {hardscape === '3d' ? '平面布线' : '查看 3D 空房'}
          </button>}
          <button type="button" className="btn btn-ghost cam-btn hardscape-toggle"
            title={hardscape ? '回到带家具的设计场景' : '进入当前户型的 3D 空房布置水管和电线'}
            onClick={() => { useWallMountDraft.getState().stop(); setHardscape(hardscape ? false : '3d') }}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" {...S}>
              <path d="M2 12h5V4h7" /><path d="M1.5 10.5v3m12-11v3" />
            </svg>
            {hardscape ? '返回家具设计' : '硬装模式'}
          </button>
          <span className="cam-sep" />
          <EditHistory />
          {hardscape === '3d' && <>
            <span className="cam-sep" />
            <IconButton title="顶视图 Top view" onClick={() => requestView('top')}><TopIcon /></IconButton>
            <IconButton title="重置视角 Reset view" onClick={() => requestView('reset')}><ResetIcon /></IconButton>
          </>}
          {!hardscape && <><span className="cam-sep" /><CameraTools /></>}
        </div>
      </div>
    </div>
  )
}
