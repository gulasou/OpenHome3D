import { useEffect, useRef, useState } from 'react'
import { get, keys, set } from 'idb-keyval'
import { useStore } from '../state/store'
import { getModel, type FurnitureInstance, type ParamSpec } from '../models/registry'
import { REFPHOTO_KEY } from '../lib/thumbnails'
import { useUI } from './uiStore'
import { canWallMount } from '../gen/wallMount'
import { useWallMountDraft } from '../state/wallMountDraft'
import { Checkbox, GhostButton, NumberInput, Section, Slider } from './components'
import FurnitureAlignment from './FurnitureAlignment'
import { DEFAULT_LAMP_LIGHT, supportsLampLight } from '../models/lampLight'
import UploadWallMountDialog from './UploadWallMountDialog'
import { measuredFurnitureSize } from '../three/runtime'

interface Photo {
  key: string
  url: string
}

/**
 * Reference photos for the selection, stored in idb-keyval as
 * `refphoto:<instanceId>:<n>`. Photos saved at upload time are keyed by the
 * model id, so those are surfaced here too as a read-only base set.
 */
function useRefPhotos(inst: FurnitureInstance) {
  const [photos, setPhotos] = useState<Photo[]>([])
  useEffect(() => {
    let alive = true
    const made: string[] = []
    ;(async () => {
      const all = await keys()
      const mine = all
        .filter(
          (k): k is string =>
            typeof k === 'string' &&
            (k.startsWith(`refphoto:${inst.id}:`) || k.startsWith(`refphoto:${inst.modelId}:`)),
        )
        .sort()
      const out: Photo[] = []
      for (const k of mine) {
        const blob = (await get(k)) as Blob | undefined
        if (!blob) continue
        const url = URL.createObjectURL(blob)
        made.push(url)
        out.push({ key: k, url })
      }
      if (alive) setPhotos(out)
      else made.forEach((u) => URL.revokeObjectURL(u))
    })()
    return () => {
      alive = false
      made.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [inst.id, inst.modelId])
  return [photos, setPhotos] as const
}

function nextPhotoIndex(photos: Photo[], instanceId: string): number {
  let max = -1
  const prefix = `refphoto:${instanceId}:`
  for (const p of photos) {
    if (p.key.startsWith(prefix)) {
      const n = parseInt(p.key.slice(prefix.length), 10)
      if (!Number.isNaN(n)) max = Math.max(max, n)
    }
  }
  return max + 1
}

/** Param display heuristic: integer steps are counts; small ranges are meters. */
function paramDisplay(spec: ParamSpec): { unit?: string; digits: number } {
  const step = spec.step ?? 0.01
  if (step >= 1) return { digits: 0 }
  const digits = step >= 0.1 ? 1 : 2
  if (spec.max !== undefined && spec.max <= 5) return { unit: 'm', digits }
  return { digits }
}

export default function SelectionPanel() {
  const inst = useStore((s) => s.furniture.find((f) => f.id === s.selectedId))
  const def = inst ? getModel(inst.modelId) : undefined
  if (!inst || !def) return null
  // key forces a clean remount (and photo reload) per selected instance
  return <SelectionView key={`${inst.id}:${inst.modelId}`} inst={inst} isParametric={def.kind === 'parametric'} params={def.params ?? []} />
}

function SelectionView({
  inst,
  params,
  isParametric,
}: {
  inst: FurnitureInstance
  params: ParamSpec[]
  isParametric: boolean
}) {
  const setParam = useStore((s) => s.setParam)
  const setScale = useStore((s) => s.setScale)
  const resetShape = useStore((s) => s.resetShape)
  const setFurnitureLocked = useStore((s) => s.setFurnitureLocked)
  const pushToast = useUI((s) => s.pushToast)
  const mounting = useWallMountDraft(s => s.target?.id === inst.id)
  const pickingSupport = useUI(s => s.supportPicker === inst.id)
  const supportName = useStore(s => inst.supportId ? s.furniture.find(f => f.id === inst.supportId)?.label : undefined)
  useEffect(() => {
    if (!pickingSupport) return
    return () => { useUI.setState({ supportPicker: null }) }
  }, [pickingSupport])
  const upload = useStore(s => s.uploads.find(def => def.id === inst.modelId))
  const [mountSettings,setMountSettings] = useState(false)
  const [measured,setMeasured] = useState<[number,number,number] | null>(null)
  useEffect(() => {
    setMeasured(null)
    const timer = setInterval(() => {
      const size = measuredFurnitureSize(inst.id)
      if (size) { setMeasured(size);clearInterval(timer) }
    },200)
    return () => clearInterval(timer)
  },[inst])
  const fileRef = useRef<HTMLInputElement>(null)
  const [photos, setPhotos] = useRefPhotos(inst)
  const addedPhotoUrls = useRef<string[]>([])
  useEffect(() => () => {
    addedPhotoUrls.current.forEach((url) => URL.revokeObjectURL(url))
    addedPhotoUrls.current = []
  }, [inst.modelId])

  const addPhotos = async (files: File[]) => {
    let n = nextPhotoIndex(photos, inst.id)
    // Own all URLs before async writes, including a selection change mid-save.
    const added = files.map((file) => ({ key: REFPHOTO_KEY(inst.id, n++), url: URL.createObjectURL(file) }))
    addedPhotoUrls.current.push(...added.map((photo) => photo.url))
    for (let i = 0; i < files.length; i++) await set(added[i].key, files[i])
    setPhotos([...photos, ...added])
    pushToast(files.length === 1 ? '已添加参考照片 Reference photo added' : `已添加 ${files.length} 张参考照片 Reference photos added`)
  }

  return (
    <Section title="选中 Selection">
      <div className="sel-name">{inst.label}</div>
      <div className="sel-source">{isParametric ? '内建 built-in' : '导入模型 imported model'}</div>
      {measured ? <div className="furniture-dimensions">
        {(['实际宽度（米）','实际高度（米）','实际长度（米）'] as const).map((label,axis)=><NumberInput key={label} label={label}
          value={inst.dimensions ? inst.dimensions[axis]*inst.scale : measured[axis]} min={.01} max={100*inst.scale} step={.05}
          onCommit={value=>{
            const dimensions = inst.dimensions ? [...inst.dimensions] : measured.map(v=>v/inst.scale)
            dimensions[axis]=value/inst.scale
            useStore.getState().setFurnitureDimensions(inst.id,dimensions as [number,number,number])
          }}/>) }
        <p className="caption">长、宽、高可独立调整，会改变模型比例。</p>
        {inst.dimensions && <GhostButton onClick={()=>resetShape(inst.id)}>恢复默认尺寸 Reset dimensions</GhostButton>}
      </div> : <p className="caption">正在读取模型尺寸…</p>}
      {upload&&<GhostButton onClick={()=>setMountSettings(true)}>壁挂设置 Wall mounting settings</GhostButton>}
      {upload&&mountSettings&&<UploadWallMountDialog model={upload} onClose={()=>setMountSettings(false)}/>}
      {!inst.wallMount && !mounting && getModel(inst.modelId)?.mount !== 'ceiling' && <div className="wall-mount-controls">
        {supportName && <p className="caption">当前台面 · {supportName}</p>}
        <GhostButton onClick={() => useUI.setState({ supportPicker: pickingSupport ? null : inst.id })}>{pickingSupport ? '取消选择台面' : '放到家具上'}</GhostButton>
        {pickingSupport && <p role="status" className="caption">点击 3D 场景中同一房间的下方家具，所选物品会放到顶面中央。</p>}
        {inst.supportId && <GhostButton onClick={() => {
          if (!useStore.getState().placeOnFurniture(inst.id, null)) pushToast('房间内没有足够的空地')
        }}>移回地面</GhostButton>}
      </div>}
      {!inst.wallMount && !mounting && !inst.supportId && <FurnitureAlignment inst={inst} />}
      {supportsLampLight(inst.modelId) && <div className="wall-mount-controls">
        <Checkbox label="灯具开关 Light on" checked={(inst.light ?? DEFAULT_LAMP_LIGHT).enabled}
          onChange={enabled => useStore.getState().setLampLight(inst.id, { ...(inst.light ?? DEFAULT_LAMP_LIGHT), enabled })} />
        <NumberInput label="灯具亮度 Brightness" value={(inst.light ?? DEFAULT_LAMP_LIGHT).intensity} min={0} max={150} step={5}
          onCommit={intensity => useStore.getState().setLampLight(inst.id, { ...(inst.light ?? DEFAULT_LAMP_LIGHT), intensity })} />
        <label className="wall-color-control">灯光颜色 Light color<input type="color" aria-label="灯光颜色 Light color"
          value={(inst.light ?? DEFAULT_LAMP_LIGHT).color} onFocus={() => useStore.getState().beginEdit()} onBlur={() => useStore.getState().endEdit()}
          onChange={e => useStore.getState().setLampLight(inst.id, { ...(inst.light ?? DEFAULT_LAMP_LIGHT), color: e.target.value })} /></label>
        <p className="caption">降低“光照调试”中的环境亮度，更容易查看灯光效果。</p>
      </div>}

      {canWallMount(inst.modelId) && <div className="wall-mount-controls">
        <GhostButton onClick={() => useWallMountDraft.getState().start(inst.id)}>{inst.wallMount ? '重新选墙 Choose wall' : '挂到墙上 Mount on wall'}</GhostButton>
        {mounting && <><p className="caption">在 3D 中指向所属房间的墙面，绿色预览可点击安装。</p><GhostButton onClick={() => useWallMountDraft.getState().stop()}>取消安装 Cancel</GhostButton></>}
        {inst.wallMount && <>
          <NumberInput label="底部离地高度（米）" value={inst.wallMount.bottom} min={0} step={.05} onCommit={bottom => useStore.getState().mountFurniture(inst.id, { ...inst.wallMount!, bottom })} />
          <GhostButton onClick={() => useStore.getState().unmountFurniture(inst.id)}>取消壁挂 Place on floor</GhostButton>
          <p className="caption">拖动或 ← → 沿墙移动（以正对墙面为准），↑ ↓ 调整高度；步长跟随网格。朝向自动跟随墙面，换一换时保留。</p>
        </>}
      </div>}
      {!inst.wallMount && <><Checkbox
        label="换一换时保留 Keep on shuffle"
        checked={inst.source !== 'generated' || !!inst.locked}
        onChange={(locked) => setFurnitureLocked(inst.id, locked)}
      />
      <p className="caption">手工调整后自动保留。取消勾选可参与重排。<br />Edits are kept. Uncheck to regenerate.</p>
      </>}

      <div className="lbl" style={{ marginBottom: 5 }}>
        参考照片 Reference photos
      </div>
      {photos.length > 0 && (
        <div className="refphotos">
          {photos.map((p) => (
            <img className="refthumb" key={p.key} src={p.url} alt="参考 reference" />
          ))}
        </div>
      )}
      {photos.length === 0 && (
        <p className="caption" style={{ margin: '0 0 6px' }}>
          暂无参考照片 — 添加一张可引导 AI 出图风格
          <br />
          No reference photo — add one to guide AI renders
        </p>
      )}
      <button type="button" className="btn btn-ghost" style={{ width: '100%' }} onClick={() => fileRef.current?.click()}>
        + 添加参考照片 Add reference photo
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          if (files.length) void addPhotos(files)
          e.target.value = ''
        }}
      />

      {isParametric && params.length > 0 && (
        <div style={{ marginTop: 10 }}>
          {params.filter(spec => !inst.dimensions || !['Width','Height','Depth','Size'].includes(spec.key)).map((spec) => {
            const current = inst.params[spec.key] ?? spec.default
            if (spec.kind === 'boolean') {
              return (
                <Checkbox
                  key={spec.key}
                  label={spec.label}
                  checked={current === true}
                  onChange={(v) => setParam(inst.id, spec.key, v)}
                />
              )
            }
            const { unit, digits } = paramDisplay(spec)
            return (
              <NumberInput
                key={spec.key}
                label={spec.label}
                value={typeof current === 'number' ? current : (spec.default as number)}
                min={spec.min}
                max={spec.max}
                step={spec.step}
                digits={digits}
                unit={unit}
                onCommit={(v) => setParam(inst.id, spec.key, v)}
              />
            )
          })}
          <div className="btn-row">
            <GhostButton onClick={() => resetShape(inst.id)}>重置形状 Reset shape</GhostButton>
          </div>
        </div>
      )}

      {!isParametric && (
        <div style={{ marginTop: 10 }}>
          <Slider
            label="缩放 Scale"
            value={Math.round(inst.scale * 100)}
            min={10}
            max={200}
            step={1}
            display={`${Math.round(inst.scale * 100)}%`}
            onChange={(v) => setScale(inst.id, v / 100)}
          />
        </div>
      )}
    </Section>
  )
}
