import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { useStore } from '../../state/store'
import { useUI } from '../uiStore'
import { usePanoramaTour } from '../../state/panoramaTour'
import { prepareRenderedPanorama, readTour, suggestViewpoint, tourBlob, tourRooms, viewpointFits, type TourNode } from '../../lib/panorama'
import { useAiTask } from '../../state/aiTask'
import { LOCAL_AI_ENABLED } from '../../lib/ai'
import { useAiStatus } from '../../lib/useAiStatus'
import { generatePanoramaTour } from '../../three/runtime'
import { footprintPolygon } from '../../gen/architectureGeometry'
import { footprintOf, getModel } from '../../models/registry'
import { uid } from '../../lib/prng'
import PlanDialog from '../PlanDialog'
import PanoramaViewer from '../PanoramaViewer'
import { GhostButton, PrimaryButton } from '../components'
import type { PlanPoint } from '../../state/architecture'

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement('a')
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function PanoramaTour() {
  const home = useStore(s => s.home), furniture = useStore(s => s.furniture), wallHeight = useStore(s => s.wallHeight)
  const tour = usePanoramaTour(s => s.tour), setTour = usePanoramaTour(s => s.setTour)
  const rooms = useMemo(() => tourRooms(home, wallHeight), [home, wallHeight])
  const close = useUI(s => s.closeModal)
  const [mode, setMode] = useState<'setup' | 'view'>(tour ? 'view' : 'setup')
  const [points, setPoints] = useState<Record<string, PlanPoint | null>>(() => Object.fromEntries(rooms.map(r => {
    const old = tour?.nodes.find(n => n.id === r.room.id)
    const at: PlanPoint | null = old ? [old.position[0], old.position[2]] : null
    return [r.room.id, at && viewpointFits(home, furniture, r, at) ? at : suggestViewpoint(home, furniture, r)]
  })))
  const [chosen, setChosen] = useState(() => rooms.map(r => r.room.id))
  const [roomId, setRoomId] = useState(rooms[0]?.room.id ?? '')
  const [nodeId, setNodeId] = useState(tour?.nodes[0]?.id ?? '')
  const [edit, setEdit] = useState(false), [target, setTarget] = useState('')
  const [pending, setPending] = useState<{ yaw: number; pitch: number } | null>(null)
  const [error, setError] = useState(''), [busy, setBusy] = useState('')
  const abort = useRef<AbortController | null>(null)
  const mounted = useRef(true), file = useRef<HTMLInputElement>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; abort.current?.abort() } }, [])
  const active = rooms.find(r => r.room.id === roomId), levelRooms = rooms.filter(r => r.levelId === active?.levelId)
  const node = tour?.nodes.find(n => n.id === nodeId) ?? tour?.nodes[0]
  const ai = useAiTask(), status = useAiStatus()
  const aiBusy = ['preparing', 'running', 'saving'].includes(ai.phase)
  const [dismissed, setDismissed] = useState('')
  const [candidate, setCandidate] = useState<{ id: string; image: string } | null>(null)
  const result = ai.result?.meta.aspect === '2:1' && ai.result.record.source === node?.image && ai.result.meta.id !== dismissed ? ai.result : null
  const preview = candidate && candidate.id === result?.meta.id ? candidate.image : null
  useEffect(() => {
    if (!result) return
    let active = true
    void prepareRenderedPanorama(result.record.image).then(image => {
      if (active) setCandidate({ id: result.meta.id, image })
    }).catch(reason => { if (active) { setDismissed(result.meta.id); setError(String(reason)) } })
    return () => { active = false }
  }, [result])
  const renderRoom = async () => {
    if (!node || aiBusy) return
    setError(''); setEdit(false); setPending(null)
    await ai.start(async () => ({
      provider: 'codex', image: node.image, aspect: '2:1', images: [],
      prompt: '将整张房间全景重绘为真实室内摄影。保留门窗、家具的位置、比例与颜色，仅改善材质纹理、自然光和接触阴影。不要增加物件、文字或边框。',
      seed: useStore.getState().seed, presets: ['写实全景'],
    }))
    const error = useAiTask.getState().error
    if (error && mounted.current) setError(error)
  }
  const polygonPoints = (polygon: PlanPoint[]) => polygon.map(p => p.join(',')).join(' ')
  const allPoints = levelRooms.flatMap(r => r.polygon)
  const minX = allPoints.length ? Math.min(...allPoints.map(p => p[0])) : 0, minZ = allPoints.length ? Math.min(...allPoints.map(p => p[1])) : 0
  const width = allPoints.length ? Math.max(...allPoints.map(p => p[0])) - minX : 1, depth = allPoints.length ? Math.max(...allPoints.map(p => p[1])) - minZ : 1
  const movePoint = (e: PointerEvent<SVGSVGElement>) => {
    if (!active || busy) return
    const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse())
    const next: PlanPoint = [at.x, at.y]
    if (!viewpointFits(home, furniture, active, next)) { setError('这里不能站立：请避开墙体、家具、门区、楼梯及挑空。'); return }
    setPoints(previous => ({ ...previous, [roomId]: next })); setError('')
  }
  const run = async () => {
    const controller = new AbortController(); abort.current = controller
    setBusy('准备模型…'); setError('')
    try {
      if (!chosen.length || chosen.length > 100) throw new Error('请选择 1–100 个室内房间')
      const nodes: Omit<TourNode, 'image' | 'hotspots'>[] = rooms.filter(r => chosen.includes(r.room.id)).map(r => {
        const at = points[r.room.id]
        if (!at || !viewpointFits(home, furniture, r, at)) throw new Error(`请先调整 ${r.room.name} 的观看点`)
        return { id: r.room.id, name: r.room.name, levelId: r.levelId, levelName: r.levelName, position: [at[0], 1.6, at[1]] }
      })
      const result = await generatePanoramaTour(nodes, controller.signal, done => setBusy(`已生成 ${done} / ${nodes.length} 个房间`))
      controller.signal.throwIfAborted(); tourBlob(result)
      setTour(result); setNodeId(result.nodes[0].id); setMode('view'); setEdit(false); setPending(null)
    } catch (reason) {
      if (mounted.current) setError(controller.signal.aborted ? '已取消；上一次完整漫游仍然保留。' : reason instanceof Error ? reason.message : String(reason))
    } finally { abort.current = null; if (mounted.current) setBusy('') }
  }
  const openFile = async (selected: File) => {
    const controller = new AbortController(); abort.current = controller
    setBusy('读取漫游…'); setError('')
    try {
      const next = await readTour(selected); controller.signal.throwIfAborted()
      setTour(next); setNodeId(next.nodes[0].id); setMode('view'); setEdit(false); setPending(null)
    } catch (reason) { if (mounted.current) setError(controller.signal.aborted ? '已取消读取' : reason instanceof Error ? reason.message : String(reason)) }
    finally { abort.current = null; if (mounted.current) setBusy('') }
  }
  const visit = (id: string) => { setNodeId(id); setPending(null); setTarget('') }
  return <PlanDialog className="tour-dialog" title="全景漫游 Panorama tour" label="全景漫游" onDismiss={() => { abort.current?.abort(); close() }} actions={<>
    <GhostButton onClick={() => { abort.current?.abort(); close() }}>关闭 Close</GhostButton>
    {busy ? <GhostButton onClick={() => abort.current?.abort()}>取消生成 / 读取</GhostButton> : mode === 'setup' && <PrimaryButton onClick={run} disabled={!rooms.length}>生成全景 Generate</PrimaryButton>}
  </>}>
    <div className="btn-row">
      <GhostButton disabled={!!busy} onClick={() => setMode('setup')}>观看点设置</GhostButton>
      <GhostButton disabled={!!busy || !tour} onClick={() => setMode('view')}>预览漫游</GhostButton>
      <GhostButton disabled={!!busy} onClick={() => file.current?.click()}>打开漫游</GhostButton>
      <GhostButton disabled={!!busy || !tour} onClick={() => { try { if (tour) download(tourBlob(tour), '全景漫游.home3d-tour') } catch (reason) { setError(String(reason)) } }}>导出漫游</GhostButton>
      <input ref={file} type="file" accept=".home3d-tour" hidden onChange={e => { const selected = e.target.files?.[0]; e.target.value = ''; if (selected) void openFile(selected) }}/>
    </div>
    <p className="caption">全景保留生成时的布置；修改家具后需重新生成。刷新会丢失未导出的漫游。<br/>室内采用简易平顶展示，不修改建筑结构。重新生成会替换原全景及热点。</p>
    {error && <p role="alert">{error}</p>}{busy && <p role="status">{busy}</p>}
    {mode === 'setup' && <fieldset disabled={!!busy} className="tour-setup">
      <label>楼层 <select className="input" aria-label="漫游楼层" value={active?.levelId ?? ''} onChange={e => setRoomId(rooms.find(r => r.levelId === e.target.value)!.room.id)}>
        {[...new Map(rooms.map(r => [r.levelId, r.levelName])).entries()].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>调整房间 <select className="input" aria-label="观看点房间" value={roomId} onChange={e => setRoomId(e.target.value)}>
        {levelRooms.map(r => <option key={r.room.id} value={r.room.id}>{r.room.name}</option>)}
      </select></label>
      <p>勾选需要生成的房间；点击图纸或拖动圆点调整当前房间的站立位置（视线高 1.6 m）。</p>
      <div className="tour-room-list">{rooms.map(r => <label key={r.room.id}><input type="checkbox" value={r.room.id} checked={chosen.includes(r.room.id)} onChange={e => setChosen(ids => e.target.checked ? [...ids, r.room.id] : ids.filter(id => id !== r.room.id))}/>
        {r.levelName} · {r.room.name}{!points[r.room.id] && ' — 请手动设置观看点'}</label>)}</div>
      {!rooms.length && <p>当前工程没有可生成全景的室内房间。</p>}
      {!!levelRooms.length && <svg className="tour-map" aria-label="全景观看点平面图" viewBox={`${minX - .5} ${minZ - .5} ${width + 1} ${depth + 1}`}
        onPointerDown={e => { if (e.button === 0 && e.isPrimary && !busy) { e.currentTarget.setPointerCapture(e.pointerId); movePoint(e) } }}
        onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) movePoint(e) }}
        onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId) }}
        onPointerCancel={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId) }}>
        {levelRooms.map(r => <polygon key={r.room.id} points={polygonPoints(r.polygon)} fill={r.room.id === roomId ? 'var(--blue)' : 'white'} stroke="var(--ink)" strokeWidth=".04"/>)}
        {home.architecture?.spaces.filter(s => s.levelId === active?.levelId && ['void', 'stair', 'ledge'].includes(s.kind)).map(s => <polygon key={s.id} points={polygonPoints(s.polygon)} fill="var(--pink)"/>)}
        {home.architecture?.walls.filter(w => w.levelId === active?.levelId).map(w => <line key={w.id} x1={w.start[0]} y1={w.start[1]} x2={w.end[0]} y2={w.end[1]} stroke="var(--ink)" strokeWidth={w.thickness}/>)}
        {furniture.filter(f => levelRooms.some(r => r.room.id === f.roomId)).map(f => {
          const model = getModel(f.modelId), r = home.rooms.find(r => r.id === f.roomId)!
          if (!model) return null
          const [w, d] = footprintOf(model, f.params, f.scale, f.dimensions)
          return <polygon key={f.id} points={polygonPoints(footprintPolygon([r.rect.x + f.position[0], r.rect.z + f.position[1]], w, d, f.rotationY))} fill="var(--paper)" stroke="var(--ink)" strokeWidth=".025"/>
        })}
        {levelRooms.map(r => points[r.room.id] && <g key={r.room.id} data-tour-point={r.room.id}><circle cx={points[r.room.id]![0]} cy={points[r.room.id]![1]} r={Math.max(width, depth) / 35} fill={r.room.id === roomId ? 'var(--yellow)' : 'var(--blue)'} stroke="var(--ink)" strokeWidth=".03"/>
          <text x={points[r.room.id]![0]} y={points[r.room.id]![1] - .4} fontSize={Math.max(width, depth) / 40} textAnchor="middle">{r.room.name}</text></g>)}
      </svg>}
    </fieldset>}
    {mode === 'view' && tour && node && <>
      <label>当前房间 <select className="input" aria-label="全景房间" disabled={!!busy} value={node.id} onChange={e => visit(e.target.value)}>
        {tour.nodes.map(n => <option key={n.id} value={n.id}>{n.levelName} · {n.name}</option>)}
      </select></label>
      <div className="btn-row"><GhostButton disabled={!!busy || !!preview} aria-pressed={edit} onClick={() => { setEdit(!edit); setPending(null) }}>{edit ? '结束热点编辑' : '编辑热点'}</GhostButton>
        <GhostButton onClick={() => { const link = document.createElement('a'); link.href = preview ?? node.image; link.download = '全景.jpg'; link.click() }}>下载当前全景 JPG</GhostButton>
        {preview && result ? <>
          <PrimaryButton onClick={() => {
            const next = { ...tour, nodes: tour.nodes.map(n => n.id === node.id ? { ...n, image: preview } : n) }
            try { tourBlob(next); setTour(next); setDismissed(result.meta.id); setError('') }
            catch (reason) { setError(String(reason)) }
          }}>使用这张全景</PrimaryButton>
          <GhostButton onClick={() => setDismissed(result.meta.id)}>保留原图</GhostButton>
        </> : <GhostButton disabled={!!busy || aiBusy || !status?.codex.available || !!status.busy} onClick={renderRoom}>AI 写实全景</GhostButton>}</div>
      <p className="caption" role="status">{preview ? '写实预览：环视检查门窗、接缝与热点，确认后替换当前房间。'
        : aiBusy ? 'AI 渲染中，可关闭面板。任务完成后回到对应房间查看。'
        : !LOCAL_AI_ENABLED ? '写实渲染需要启用 AI 的客户端。'
        : status && !status.codex.available ? status.codex.reason || 'Codex 暂不可用'
        : status?.busy ? '另一个 AI 任务进行中。' : '将当前房间全景发送给 Codex，生成一张写实预览。'}</p>
      <p className="caption">{edit ? '点击全景中的门口，再选择目标房间添加单向热点；返回热点需到另一个房间添加。' : '拖动环视，点击热点切换房间；也可使用上方房间列表。'}</p>
      <PanoramaViewer node={preview ? { ...node, image: preview } : node} names={Object.fromEntries(tour.nodes.map(n => [n.id, n.name]))} edit={edit && !busy && !preview} onPick={(yaw, pitch) => { setPending({ yaw, pitch }); setTarget('') }} onVisit={visit} onError={setError}/>
      {edit && pending && <div className="btn-row"><select className="input" aria-label="热点目标房间" value={target} onChange={e => setTarget(e.target.value)}>
        <option value="">选择目标房间</option>{tour.nodes.filter(n => n.id !== node.id).map(n => <option key={n.id} value={n.id}>{n.levelName} · {n.name}</option>)}
      </select><GhostButton disabled={!target || node.hotspots.length >= 100} onClick={() => {
        setTour({ ...tour, nodes: tour.nodes.map(n => n.id === node.id ? { ...n, hotspots: [...n.hotspots, { id: uid(), target, ...pending }] } : n) }); setPending(null)
      }}>添加热点</GhostButton>{node.hotspots.length >= 100 && <span>每个房间最多 100 个热点</span>}</div>}
      {edit && node.hotspots.map(h => <div className="btn-row" key={h.id}><span>前往 {tour.nodes.find(n => n.id === h.target)?.name}</span><GhostButton onClick={() => setTour({ ...tour, nodes: tour.nodes.map(n => n.id === node.id ? { ...n, hotspots: n.hotspots.filter(v => v.id !== h.id) } : n) })}>删除热点</GhostButton></div>)}
    </>}
  </PlanDialog>
}
