import { useRef, useState, type PointerEvent } from 'react'
import { allModels, defaultParams, footprintOf, getModel, type FurnitureInstance } from '../models/registry'
import { matchesModelSearch } from '../models/search'
import { validateFurnitureDraft } from '../gen/architecturalFurniture'
import { footprintPolygon } from '../gen/architectureGeometry'
import type { HomeDef } from '../state/home'
import { createHistory } from '../state/history'
import { uid } from '../lib/prng'
import { PlanTrace } from './ArchitecturePanel'
import PlanFurnitureSymbol, { planSymbolFor, planSymbolLabel } from './PlanFurnitureSymbol'
import { GhostButton, NumberInput } from './components'
import { TYPE_LABELS } from './labels'

export default function PlanFurnitureEditor({ home, image, opacity, furniture, onChange }: {
  home: HomeDef; image: string | null; opacity: number
  furniture: FurnitureInstance[]; onChange: (items: FurnitureInstance[]) => void
}) {
  const plan = home.architecture!
  const rooms = home.rooms.filter(room => plan.spaces.some(space => space.id === room.id && ['room', 'balcony'].includes(space.kind)))
  const [roomId, setRoomId] = useState(rooms[0]?.id ?? '')
  const [levelId, setLevelId] = useState(plan.spaces.find(space => space.id === roomId)?.levelId ?? plan.levels[0].id)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [placing, setPlacing] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('ALL')
  const [pan, setPan] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useState([0, 0, plan.source.width, plan.source.height])
  const history = useRef(createHistory<FurnitureInstance[]>()).current
  const current = useRef(furniture)
  current.current = furniture
  const svg = useRef<SVGSVGElement>(null)
  const catalogDrag = useRef<{ pointerId: number; modelId: string; start: [number, number]; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const [preview, setPreview] = useState<{ modelId: string; client: [number, number]; point: [number, number] | null; error: string } | null>(null)
  const gesture = useRef<{ pointerId: number; start: [number, number]; view: number[]; matrix: DOMMatrix; item?: FurnitureInstance; pan: boolean } | null>(null)
  const selected = furniture.find(item => item.id === selectedId)
  const def = selected && getModel(selected.modelId)
  const visible = furniture.filter(item => plan.spaces.some(space => space.id === item.roomId && space.levelId === levelId))
  const walls = plan.walls.filter(wall => wall.levelId === levelId)
  const levelPlan = { ...plan, spaces: plan.spaces.filter(space => space.levelId === levelId), walls,
    openings: plan.openings.filter(opening => walls.some(wall => wall.id === opening.wallId)) }

  const commit = (items: FurnitureInstance[]) => {
    try {
      validateFurnitureDraft(home, items)
      if (JSON.stringify(items) !== JSON.stringify(current.current)) {
        history.record(current.current)
        current.current = items
        onChange(items)
      }
      setError('')
      return true
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    return false
  }
  const update = (patch: Partial<FurnitureInstance>) => {
    if (selected) commit(current.current.map(item => item.id === selected.id ? { ...item, ...patch, source: 'manual' } : item))
  }
  const travel = (direction: 'undo' | 'redo') => {
    const items = history[direction](current.current)
    if (items) { current.current = items; onChange(items); setError(''); setSelectedId(null) }
  }
  const point = (event: { clientX: number; clientY: number }): [number, number] => {
    const matrix = svg.current!.getScreenCTM()!
    const value = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
    return [value.x, value.y]
  }
  const itemAt = (modelId: string, at: [number, number]): FurnitureInstance | null => {
    const model = getModel(modelId), room = rooms.find(value => value.id === roomId)
    if (!model || !room) return null
    return { id: uid(), roomId, modelId, label: model.name,
      position: [at[0] * plan.source.scale - room.rect.x, at[1] * plan.source.scale - room.rect.z],
      rotationY: 0, params: defaultParams(model), scale: 1, source: 'manual' }
  }
  const dropPoint = (event: { clientX: number; clientY: number }) => {
    const target = document.elementFromPoint(event.clientX, event.clientY)
    return target && svg.current?.contains(target) ? point(event) : null
  }
  const catalogMove = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = catalogDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (!drag.moved && Math.hypot(event.clientX - drag.start[0], event.clientY - drag.start[1]) < 6) return
    drag.moved = true
    suppressClick.current = true
    const at = dropPoint(event), item = at && itemAt(drag.modelId, at)
    let message = ''
    if (at) {
      try {
        if (!item) throw new Error('请先选择可摆放家具的房间 Select a room first')
        validateFurnitureDraft(home, [...current.current, item])
      } catch (reason) { message = reason instanceof Error ? reason.message : String(reason) }
    }
    setPreview({ modelId: drag.modelId, client: [event.clientX, event.clientY], point: at, error: message })
  }
  const catalogEnd = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = catalogDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    catalogDrag.current = null
    setPreview(null)
    if (drag.moved && event.type === 'pointerup') {
      const at = dropPoint(event), item = at && itemAt(drag.modelId, at)
      if (item && commit([...current.current, item])) {
        setSelectedId(item.id); setPlacing(null); setPan(false)
      } else if (!at) setError('已取消添加：请将家具拖到图纸内 Drop furniture onto the plan')
      else if (!item) setError('请先选择可摆放家具的房间 Select a room first')
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const down = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || gesture.current) return
    const start = point(event)
    const id = (event.target as Element).closest('[data-furniture-id]')?.getAttribute('data-furniture-id')
    const item = visible.find(value => value.id === id)
    if (!pan && placing) {
      const added = itemAt(placing, start)
      if (!added) { setError('请先选择可摆放家具的房间 Select a room first'); return }
      commit([...current.current, added])
      return
    }
    if (!pan) {
      setSelectedId(item?.id ?? null)
      if (item) setRoomId(item.roomId)
    }
    if (pan || item) {
      history.begin()
      gesture.current = { pointerId: event.pointerId, start, view, matrix: svg.current!.getScreenCTM()!.inverse(), item, pan }
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const drag = gesture.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (drag.pan) {
      // Use the gesture's original matrix: panning changes the live SVG transform.
      const next = new DOMPoint(event.clientX, event.clientY).matrixTransform(drag.matrix)
      setView([drag.view[0] - (next.x - drag.start[0]), drag.view[1] - (next.y - drag.start[1]), drag.view[2], drag.view[3]])
    } else if (drag.item) {
      const next = point(event), item = drag.item
      commit(current.current.map(value => value.id === item.id ? { ...value, source: 'manual',
        position: [item.position[0] + (next[0] - drag.start[0]) * plan.source.scale,
          item.position[1] + (next[1] - drag.start[1]) * plan.source.scale] } : value))
    }
  }
  const end = (event: PointerEvent<SVGSVGElement>) => {
    if (gesture.current?.pointerId !== event.pointerId) return
    gesture.current = null
    history.end()
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const zoom = (factor: number) => setView(([x, y, w, h]) => {
    const width = Math.max(plan.source.width / 8, Math.min(plan.source.width * 2, w * factor)), ratio = width / w
    return [x + (w - width) / 2, y + (h - h * ratio) / 2, width, h * ratio]
  })
  const previewModel = preview && getModel(preview.modelId)
  const previewParams = previewModel && defaultParams(previewModel)
  const previewSize = previewModel && footprintOf(previewModel, previewParams!)

  return <section className="plan-furniture-editor" aria-label="2D 家具编辑" onKeyDown={event => {
    if (event.key === 'Escape' && catalogDrag.current?.moved) {
      event.preventDefault(); event.stopPropagation(); catalogDrag.current = null; setPreview(null); return
    }
    if ((event.target as HTMLElement).closest('input,select,textarea')) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault(); travel(event.shiftKey ? 'redo' : 'undo')
    }
  }}>
    <div className="plan-furniture-tools">
      <label>楼层 <select className="input" aria-label="家具楼层" value={levelId} onChange={event => {
        const id = event.target.value
        setLevelId(id); setRoomId(rooms.find(room => plan.spaces.some(space => space.id === room.id && space.levelId === id))?.id ?? '')
        setSelectedId(null); setError('')
      }}>{plan.levels.map(level => <option key={level.id} value={level.id}>{level.name}</option>)}</select></label>
      <label>房间 <select className="input" aria-label="家具房间" value={roomId} onChange={event => { setRoomId(event.target.value); setSelectedId(null) }}>
        {rooms.filter(room => plan.spaces.some(space => space.id === room.id && space.levelId === levelId)).map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
      </select></label>
      <GhostButton disabled={!history.flags().canUndo} onClick={() => travel('undo')}>撤销 Undo</GhostButton>
      <GhostButton disabled={!history.flags().canRedo} onClick={() => travel('redo')}>重做 Redo</GhostButton>
      <GhostButton aria-label="放大图纸" onClick={() => zoom(.8)}>放大 +</GhostButton>
      <GhostButton aria-label="缩小图纸" onClick={() => zoom(1.25)}>缩小 −</GhostButton>
      <GhostButton onClick={() => setView([0, 0, plan.source.width, plan.source.height])}>全图 Fit</GhostButton>
      <GhostButton aria-pressed={pan} onClick={() => { setPan(!pan); setPlacing(null) }}>{pan ? '结束平移' : '平移图纸'}</GhostButton>
      <GhostButton aria-pressed={!pan && !placing} onClick={() => { setPan(false); setPlacing(null) }}>选择 / 移动</GhostButton>
    </div>
    <p className="caption plan-furniture-message" role={error || preview?.error ? 'alert' : 'status'}>{preview ? preview.error || '拖到所选房间内，松手添加；图纸外松手取消。' : error || (pan ? '拖动图纸平移' : placing ? `在所选房间内点击放置：${getModel(placing)?.name}；完成后点「选择 / 移动」` : '从家具库拖动平面图到所选房间；也可点击家具卡片后点击图纸放置。')}</p>
    <div className="plan-furniture-workspace">
    <PlanTrace ref={svg} plan={levelPlan} image={image} opacity={opacity} viewBox={view.join(' ')}
      className="plan-furniture-canvas" aria-label="家具摆放图纸" onPointerDown={down} onPointerMove={move}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
      {visible.map(item => {
        const model = getModel(item.modelId)!, room = rooms.find(value => value.id === item.roomId)!
        const [w, d] = footprintOf(model, item.params, item.scale, item.dimensions)
        const center: [number, number] = [room.rect.x + item.position[0], room.rect.z + item.position[1]]
        const corners = footprintPolygon(center, w, d, item.rotationY)
        const points = corners.map(([x, z]) => `${x / plan.source.scale},${z / plan.source.scale}`).join(' ')
        const x = center[0] / plan.source.scale, y = center[1] / plan.source.scale
        const bottom = Math.max(...corners.map(point => point[1])) / plan.source.scale
        return <g key={item.id} data-furniture-id={item.id} className={item.id === selectedId ? 'selected' : ''}>
          <polygon className="plan-furniture-hit" points={points}/>
          <g transform={`translate(${x} ${y}) rotate(${-item.rotationY * 180 / Math.PI})`}>
            <PlanFurnitureSymbol model={model} params={item.params} width={w / plan.source.scale} depth={d / plan.source.scale}/>
          </g>
          {(item.id === selectedId || planSymbolFor(model) === 'generic') && <text x={x} y={bottom + view[2] / 55} fontSize={view[2] / 65} textAnchor="middle">
            {item.label}{planSymbolFor(model) === 'generic' ? ' · 通用图例' : ''}
          </text>}
          <title>{item.label} · {w.toFixed(2)} × {d.toFixed(2)} m</title>
        </g>
      })}
      {preview?.point && previewModel && previewSize && <g className={`plan-furniture-drop${preview.error ? ' invalid' : ''}`}
        transform={`translate(${preview.point[0]} ${preview.point[1]})`}>
        <PlanFurnitureSymbol model={previewModel} params={previewParams!} width={previewSize[0] / plan.source.scale} depth={previewSize[1] / plan.source.scale}/>
        <rect x={-previewSize[0] / plan.source.scale / 2} y={-previewSize[1] / plan.source.scale / 2}
          width={previewSize[0] / plan.source.scale} height={previewSize[1] / plan.source.scale}/>
      </g>}
    </PlanTrace>
    <details className="plan-furniture-library" open>
      <summary>平面家具库 Plan furniture</summary>
      <p className="caption">拖动线稿添加 · 点击也可放置<br/>手机可在名称处滑动列表</p>
      <div className="plan-furniture-tools">
        <input className="input" aria-label="搜索 2D 家具" placeholder="搜索家具 Search…" value={search} onChange={event => setSearch(event.target.value)}/>
        <select className="input" aria-label="2D 家具分类" value={category} onChange={event => setCategory(event.target.value)}>
          <option value="ALL">全部分类 All</option>{Object.entries(TYPE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <div className="plan-furniture-models">
        {allModels().filter(model => (category === 'ALL' || model.type === category) && matchesModelSearch(model, search)).map(model => {
          const params = defaultParams(model), [width, depth] = footprintOf(model, params)
          return <button key={model.id} type="button" className={`card${placing === model.id ? ' current' : ''}`} title={model.name}
            data-model-id={model.id} aria-pressed={placing === model.id}
            onPointerDown={event => {
              if (event.button !== 0 || !event.isPrimary || gesture.current || catalogDrag.current) return
              suppressClick.current = false
              if (event.pointerType === 'touch' && !(event.target as Element).closest('.plan-furniture-preview')) return
              catalogDrag.current = { pointerId: event.pointerId, modelId: model.id, start: [event.clientX, event.clientY], moved: false }
              event.currentTarget.setPointerCapture(event.pointerId)
            }} onPointerMove={catalogMove} onPointerUp={catalogEnd} onPointerCancel={catalogEnd} onLostPointerCapture={catalogEnd}
            onDragStart={event => event.preventDefault()} onClick={event => {
            if (suppressClick.current && event.detail !== 0) { suppressClick.current = false; return }
            setPlacing(model.id); setPan(false); setSelectedId(null); setError('')
            svg.current?.scrollIntoView({ block: 'nearest' })
          }}>
            <svg className="plan-furniture-preview" viewBox={`${-width / 2} ${-depth / 2} ${width} ${depth}`} aria-hidden="true">
              <PlanFurnitureSymbol model={model} params={params} width={width} depth={depth}/>
            </svg>
            <span className="card-name">{model.name}</span>
            <span className="caption">{planSymbolLabel(model)} · {width.toFixed(2)} × {depth.toFixed(2)} m</span>
          </button>
        })}
      </div>
    </details>
    </div>
    <label>已摆家具 <select className="input" aria-label="已摆家具" value={selectedId ?? ''} onChange={event => {
      setSelectedId(event.target.value || null); setPlacing(null); setPan(false)
      const item = furniture.find(value => value.id === event.target.value)
      if (item) setRoomId(item.roomId)
    }}><option value="">请选择家具</option>{visible.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
    {selected && def && <div className="plan-furniture-properties">
      <strong>{selected.label}</strong>
      <NumberInput label="位置 X" value={selected.position[0]} min={-1000} max={1000} step={.01} unit="m" onCommit={value => update({ position: [value, selected.position[1]] })}/>
      <NumberInput label="位置 Z" value={selected.position[1]} min={-1000} max={1000} step={.01} unit="m" onCommit={value => update({ position: [selected.position[0], value] })}/>
      <NumberInput label="角度 Angle" value={selected.rotationY * 180 / Math.PI} min={-360} max={360} step={1} unit="°" onCommit={value => update({ rotationY: value * Math.PI / 180 })}/>
      <GhostButton onClick={() => update({ rotationY: (selected.rotationY + Math.PI / 2) % (Math.PI * 2) })}>旋转 90°</GhostButton>
      {def.params?.filter(spec => ['Width', 'Depth', 'Size'].includes(spec.key) && spec.kind === 'number').map(spec => <NumberInput key={spec.key} label={spec.label}
        value={selected.params[spec.key] as number} min={spec.min ?? .01} max={spec.max ?? 100} step={spec.step ?? .01} unit="m"
        onCommit={value => update({ params: { ...selected.params, [spec.key]: value } })}/>)}
      <NumberInput label="等比缩放 Scale" value={selected.scale} min={.1} max={2} step={.05} unit="×" onCommit={value => update({ scale: value })}/>
      <GhostButton onClick={() => { commit(furniture.filter(item => item.id !== selected.id)); setSelectedId(null) }}>删除家具 Delete</GhostButton>
    </div>}
    {preview && !preview.point && previewModel && previewSize && <svg className="plan-furniture-drag-ghost" aria-hidden="true"
      style={{ left: preview.client[0], top: preview.client[1] }} viewBox={`${-previewSize[0] / 2} ${-previewSize[1] / 2} ${previewSize[0]} ${previewSize[1]}`}>
      <PlanFurnitureSymbol model={previewModel} params={previewParams!} width={previewSize[0]} depth={previewSize[1]}/>
    </svg>}
  </section>
}
