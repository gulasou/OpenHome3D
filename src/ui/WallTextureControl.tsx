import { useEffect, useRef, useState } from 'react'
import { del, set } from 'idb-keyval'
import { useStore } from '../state/store'
import { uid } from '../lib/prng'
import { loadWallTexture, prepareWallTexture, rememberWallTexture, WALL_TEXTURE_PREFIX } from '../lib/wallTexture'
import { NumberInput } from './components'
import type { WallTextureRef } from '../lib/wallTexture'

export default function WallTextureControl({ floor = false, ceiling = false, roomId }: { floor?: boolean; ceiling?: boolean; roomId?: string }) {
  const field = ceiling ? 'ceilingTexture' : floor ? 'floorTexture' : 'wallTexture', label = ceiling ? '天花板' : floor ? '地板' : '墙面'
  const texture = useStore(s => roomId && s.roomFinishes[roomId]?.[field] !== undefined ? s.roomFinishes[roomId][field] : s[field])
  const setTexture = (value: WallTextureRef | null) => {
    const s = useStore.getState()
    if (roomId) s.setRoomFinish(roomId, { [field]: value })
    else (ceiling ? s.setCeilingTexture : floor ? s.setFloorTexture : s.setWallTexture)(value)
  }
  const file = useRef<HTMLInputElement>(null), request = useRef(0)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [preview, setPreview] = useState('')
  useEffect(() => () => { request.current++ }, [])
  useEffect(() => {
    let cancelled = false
    setPreview(''); setError('')
    if (texture) void loadWallTexture(texture.key).then(({ data }) => { if (!cancelled) setPreview(data) })
      .catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : '贴图加载失败') })
    return () => { cancelled = true }
  }, [texture?.key])
  const upload = async (selected: File) => {
    const token = ++request.current, before = useStore.getState()
    setBusy(true); setError('')
    let key: string | null = null
    try {
      const prepared = await prepareWallTexture(selected)
      if (token !== request.current) return
      key = `${WALL_TEXTURE_PREFIX}${uid()}`
      // Keep immutable images for undo; only their current reference survives reload.
      await set(key, prepared.data)
      const now = useStore.getState()
      if (token !== request.current || now.activeDesignId !== before.activeDesignId || now[field] !== before[field] || now.home !== before.home || roomId && now.roomFinishes[roomId] !== before.roomFinishes[roomId]) {
        await del(key); return
      }
      rememberWallTexture(key, prepared)
      now.endEdit(); setTexture({ key, widthM: 1 })
    } catch (reason) {
      if (token === request.current) setError(reason instanceof Error ? reason.message : '贴图保存失败')
    } finally { if (token === request.current) setBusy(false) }
  }
  const cancel = () => { request.current++; setBusy(false) }
  return <div className="wall-texture-control" data-surface={ceiling ? 'ceiling' : floor ? 'floor' : 'wall'}>
    <strong>{label}贴图 {ceiling ? 'Ceiling texture' : floor ? 'Floor texture' : 'Wallpaper'}</strong>
    {preview && <img src={preview} alt={`当前${label}贴图`} />}
    <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" aria-label={`上传${label}贴图`} hidden onChange={e => {
      const selected = e.target.files?.[0]; e.target.value = ''
      if (selected) void upload(selected)
    }} />
    <button type="button" className="btn btn-ghost" onClick={() => file.current?.click()}>{texture ? '更换贴图 Replace' : '上传贴图 Upload'}</button>
    {busy && <><span role="status">正在处理图片…</span><button type="button" className="btn btn-ghost" onClick={cancel}>取消上传 Cancel</button></>}
    {texture && <>
      <NumberInput label={ceiling ? '天花板纹理宽度（米）' : floor ? '地板纹理宽度（米）' : '纹理宽度（米）'} value={texture.widthM} min={.1} max={5} step={.1} onCommit={widthM => setTexture({ ...texture, widthM })} />
      <button type="button" className="btn btn-ghost" onClick={() => { cancel(); setError(''); setTexture(null) }}>移除贴图 Remove</button>
      <span className="hint">贴图使用图片原色；移除后恢复{ceiling ? '默认天花板颜色' : floor ? '地板颜色' : '墙色'}。</span>
    </>}
    <span className="hint">JPG / PNG / WebP，最大 10 MB</span>
    {error && <span role="alert">{error}</span>}
  </div>
}
