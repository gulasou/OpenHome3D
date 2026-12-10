import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react'
import { roomPolygon } from '../gen/wallMount'
import { deriveWalls, WALL_T } from '../gen/walls'
import { quantize } from '../lib/geom'
import type { PlanPoint } from '../state/architecture'
import { homeAABB, homeForRoomLevel } from '../state/home'
import { useStore } from '../state/store'
import { useHardscapeDrawing } from '../state/hardscapeDrawing'
import { ROUTE_LABEL_LIMIT, routeLabelPoint, sameUtilityRoutePoint, utilityFloorBend, type UtilityRoute, type UtilityRouteKind, type UtilityRoutePoint } from '../state/utilityRoutes'
import { GhostButton, PrimaryButton } from './components'
import './hardscape.css'

const kinds = { water: '水管', electric: '电线' } as const
const pointsAttr = (points: UtilityRoutePoint[]) => points.map(([x, z]) => `${x},${z}`).join(' ')

function lengthOf(points: UtilityRoutePoint[]) {
  let length = 0
  for (let i = 1; i < points.length; i++) {
    const [x, z, height = 0] = points[i], [px, pz, prevHeight = 0] = points[i - 1]
    length += Math.hypot(x - px, z - pz, height - prevHeight)
  }
  return length
}

export default function HardscapeEditor({ view }: { view: '3d' | 'plan' }) {
  const home = useStore(s => s.home), activeRoomId = useStore(s => s.activeRoomId)
  const design = useStore(s => s.activeDesignId), wallHeight = useStore(s => s.wallHeight)
  const allRoutes = useStore(s => s.utilityRoutes)
  const floor = useMemo(() => homeForRoomLevel(home, activeRoomId), [home, activeRoomId])
  const level = floor.architecture?.levels[0], levelId = level?.id ?? 'base'
  const routes = allRoutes.filter(r => r.levelId === levelId)
  const [kind, setKind] = useState<UtilityRouteKind>('water')
  const [draft, setDraft] = useState<UtilityRoutePoint[]>([])
  const [cursor, setCursor] = useState<PlanPoint | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<UtilityRoute | null>(null)
  const [error, setError] = useState('')
  const selectedRoute = routes.find(r => r.id === selected)
  const drawing = !!draft.length || !!editing
  const lastHeight = draft.at(-1)?.[2] ?? 0
  useEffect(() => { setDraft([]); setCursor(null); setSelected(null); setEditing(null); setError('') }, [home, design, levelId])
  useEffect(() => {
    if (editing && !allRoutes.includes(editing)) { setEditing(null); setDraft([]); setCursor(null) }
  }, [allRoutes, editing])

  const { rooms, walls, box } = useMemo(() => {
    const plan = floor.architecture
    const rooms = floor.rooms.map(r => ({ ...r, polygon: roomPolygon(floor, r.id) }))
    const walls = plan ? plan.walls.map(w => ({
      key: w.id, from: w.start, to: w.end, thickness: w.thickness,
      openings: plan.openings.filter(o => o.wallId === w.id).map(o => ({ offset: o.offset, width: o.width, window: o.kind === 'window' })),
    })) : deriveWalls(floor, wallHeight).map(w => ({
      ...w, thickness: WALL_T, openings: [...w.doorways.map(d => ({ offset: d.u, width: d.w, window: false })),
        ...w.windows.map(d => ({ offset: d.u, width: d.w, window: true }))],
    }))
    return { rooms, walls, box: homeAABB(floor) }
  }, [floor, wallHeight])
  const extent = useMemo(() => {
    let { minX, maxX, minZ, maxZ } = box
    for (const route of allRoutes) if (route.levelId === levelId) for (const [x, z] of route.points) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
    }
    const pad = Math.max(.65, Math.max(maxX - minX, maxZ - minZ) * .1)
    return { x: minX - pad, z: minZ - pad, w: maxX - minX + pad * 2, d: maxZ - minZ + pad * 2 }
  }, [box, allRoutes, levelId])
  const labelSize = Math.min(.32, Math.max(.13, Math.max(extent.w, extent.d) * .021))
  const pointAt = (event: MouseEvent<SVGSVGElement>): PlanPoint => {
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(event.currentTarget.getScreenCTM()!.inverse())
    return [quantize(p.x), quantize(p.y)]
  }
  const addPoint = useCallback((p: UtilityRoutePoint) => {
    if (!editing) setSelected(null)
    setError('')
    setDraft(prev => {
      const last = prev.at(-1)
      if (!last) return [p]
      if (sameUtilityRoutePoint(last, p)) return prev
      const bend = utilityFloorBend(last, p)
      return bend ? [...prev, bend, p] : [...prev, p]
    })
  }, [editing])
  useHardscapeDrawing({ kind, points: draft, selectedId: selectedRoute?.id, editingId: editing?.id, onPoint: addPoint })
  const cancel = useCallback(() => { setDraft([]); setCursor(null); setEditing(null); setError('') }, [])
  useEffect(() => {
    if (!drawing) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[data-modal]')) { event.preventDefault(); cancel() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawing, cancel])
  const finish = () => {
    const store = useStore.getState()
    const id = editing?.id ?? store.addUtilityRoute(kind, levelId, draft)
    if (!id || (editing && !store.updateUtilityRoute(id, draft))) {
      setError('无法保存线路，请检查点位后重试。'); return
    }
    cancel(); setSelected(id)
  }

  return <section className="hardscape-editor" aria-label="水电布线">
    <aside className="hs-tools" aria-label="布线工具">
      <h2>水电布线</h2>
      {home.architecture && home.architecture.levels.length > 1 && <label className="hs-field">楼层
        <select className="input" aria-label="布线楼层" value={levelId} onChange={e => {
          const next = home.architecture!.spaces.find(s => s.levelId === e.target.value)
          if (next) useStore.getState().selectRoom(next.id)
        }}>{home.architecture.levels.map(l => <option key={l.id} value={l.id} disabled={!home.architecture!.spaces.some(s => s.levelId === l.id)}>{l.name}</option>)}</select>
      </label>}
      <div className="hs-kind" role="group" aria-label="线路类型">
        {(Object.keys(kinds) as UtilityRouteKind[]).map(k => <button key={k} type="button" aria-label={kinds[k]}
          data-kind={k} aria-pressed={kind === k} disabled={drawing}
          onClick={() => { setKind(k); setSelected(null); setError('') }}>
          <i className="hs-swatch" aria-hidden="true"/>{kinds[k]}
        </button>)}
      </div>
      <p className="hs-help" role="status">{error || (drawing ? `${editing ? '正在调整 · ' : ''}${draft.length} 个点 · ${lengthOf(draft).toFixed(2)} m${lastHeight > 0 ? ` · 末点离地 ${lastHeight.toFixed(2)} m` : ''}` : view === '3d' ? '点击地面或墙面布线。在墙上点选所需高度，转弯处再点一下。拖动可调整视角。' : '点击图纸可在地面布线。墙面点位请在 3D 空房中放置。')}</p>
      <PrimaryButton disabled={draft.length < 2} onClick={finish}>{editing ? '保存调整' : '完成布线'}</PrimaryButton>
      <div className="hs-draft-actions">
        <GhostButton disabled={!draft.length} onClick={() => { setDraft(draft.slice(0, -1)); setError('') }}>撤回上一点</GhostButton>
        <GhostButton disabled={!drawing} onClick={cancel}>取消草稿</GhostButton>
      </div>
      <section className="hs-list" aria-label="本层线路">
        <h3>本层线路 <span>{routes.length}</span></h3>
        {!routes.length && <p>本层还没有线路。</p>}
        {routes.map((r, i) => <button key={r.id} type="button" data-route-id={r.id} data-kind={r.kind}
          aria-pressed={r.id === selectedRoute?.id} disabled={drawing} onClick={() => setSelected(r.id)}>
          <i className="hs-swatch" aria-hidden="true"/><span>{r.label || `${kinds[r.kind]} ${i + 1}`}</span><small>{lengthOf(r.points).toFixed(2)} m</small>
        </button>)}
        {selectedRoute && !drawing && <label className="hs-field hs-annotation">管线注释
          <input className="input" key={JSON.stringify([selectedRoute.id, selectedRoute.label])} defaultValue={selectedRoute.label}
            placeholder={selectedRoute.kind === 'water' ? '例如，厨房冷水管' : '例如，客厅照明回路'} maxLength={ROUTE_LABEL_LIMIT}
            onBlur={e => {
              e.currentTarget.value = e.currentTarget.value.trim()
              useStore.getState().updateUtilityRoute(selectedRoute.id, selectedRoute.points, e.currentTarget.value)
            }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') e.currentTarget.value = selectedRoute.label ?? ''
              if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.currentTarget.blur() }
            }} />
        </label>}
        {selectedRoute && !drawing && <div className="hs-draft-actions">
          <GhostButton onClick={() => {
            setEditing(selectedRoute); setKind(selectedRoute.kind); setDraft(selectedRoute.points); setCursor(null); setError('')
          }}>调整线路</GhostButton>
          <GhostButton onClick={() => { useStore.getState().removeUtilityRoute(selectedRoute.id); setSelected(null) }}>删除线路</GhostButton>
        </div>}
      </section>
    </aside>
    {view === 'plan' && <div className="hs-sheet">
      <svg aria-label="水电布线平面图" tabIndex={0} aria-description="方向键移动定位点，回车放置，Escape 取消草稿" role="group"
        viewBox={`${extent.x} ${extent.z} ${extent.w} ${extent.d}`}
        onClick={e => addPoint(pointAt(e))} onMouseMove={e => { if (draft.length) setCursor(pointAt(e)) }} onMouseLeave={() => setCursor(null)}
        onKeyDown={e => {
          const [x, z] = cursor ?? draft.at(-1) ?? [box.cx, box.cz]
          if (e.key === 'Enter') { e.preventDefault(); addPoint([x, z]); return }
          const dir: Record<string, PlanPoint> = { ArrowUp: [0, -.1], ArrowDown: [0, .1], ArrowLeft: [-.1, 0], ArrowRight: [.1, 0] }
          if (dir[e.key]) { e.preventDefault(); setCursor([quantize(x + dir[e.key][0]), quantize(z + dir[e.key][1])]) }
        }}>
        <defs><pattern id="hs-grid" patternUnits="userSpaceOnUse" width="1" height="1">
          <path d="M 0 1 V 0 H 1" fill="none" stroke="#cbd4cf" strokeWidth=".014" />
        </pattern></defs>
        {rooms.map(r => <polygon key={r.id} points={pointsAttr(r.polygon)} fill="#fffefa" />)}
        <rect x={extent.x} y={extent.z} width={extent.w} height={extent.d} fill="url(#hs-grid)" />
        {walls.map(w => <g key={w.key} transform={`translate(${w.from.join(' ')}) rotate(${Math.atan2(w.to[1] - w.from[1], w.to[0] - w.from[0]) * 180 / Math.PI})`}>
          <line x2={Math.hypot(w.to[0] - w.from[0], w.to[1] - w.from[1])} stroke="#626c66" strokeWidth={w.thickness}/>
          {w.openings.map((o, i) => <line key={i} x1={o.offset - o.width / 2} x2={o.offset + o.width / 2} stroke={o.window ? '#aecbd1' : '#fffefa'} strokeWidth={w.thickness + .008}/>)}
        </g>)}
        {rooms.map(r => <text key={r.id} x={r.rect.x} y={r.rect.z} fontSize={labelSize} textAnchor="middle" dominantBaseline="central">{r.name}</text>)}
        {routes.filter(r => r !== editing).map(r => <g key={r.id} data-kind={r.kind} data-selected={r.id === selectedRoute?.id}>
          <polyline className="hs-line" points={pointsAttr(r.points)}/>
          {r.points.map(([x, z, h = 0], i) => i > 0 && r.points[i - 1][0] === x && r.points[i - 1][1] === z &&
            <circle className="hs-node" key={`rise-${i}`} cx={x} cy={z} r={labelSize * .38}>
              <title>竖向管段 · 离地 {(r.points[i - 1][2] ?? 0).toFixed(2)} m 至 {h.toFixed(2)} m</title>
            </circle>)}
          {r.id === selectedRoute?.id && r.points.map(([x,z], i) => <circle className="hs-node" key={i} cx={x} cy={z} r={labelSize * .26}/>)}
        </g>)}
        {routes.map(r => {
          if (!r.label || r === editing) return null
          const [x, z] = routeLabelPoint(r.points)
          return <text key={r.id} className="hs-plan-label" data-kind={r.kind} x={x} y={z} dy="-.55em"
            textAnchor="middle" fontSize={labelSize}>{r.label}</text>
        })}
        <g data-kind={kind}>
          {!!draft.length && cursor && <polyline className="hs-line hs-preview" points={pointsAttr([draft[draft.length - 1], cursor])}/>}
          <polyline className="hs-line" points={pointsAttr(draft)}/>
          {draft.map(([x,z], i) => <circle className="hs-node" key={i} cx={x} cy={z} r={labelSize * .24}/>)}
          {cursor && <circle className="hs-node" cx={cursor[0]} cy={cursor[1]} r={labelSize * .21}/>}
        </g>
      </svg>
      <span className="hs-scale">网格 1 m</span>
    </div>}
  </section>
}
