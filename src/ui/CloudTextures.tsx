import { useEffect, useRef, useState } from 'react'
import { authStatus, cloudTextureRequest } from '../lib/auth'
import { CLOUD_TEXTURE_PAGE_SIZE, type CloudTexture, type TextureSurface } from '../lib/cloudTextures'
import { modelStates } from '../lib/operations'
import { loadWallTexture, readWallTextureImage, type WallTextureImage, type WallTextureRef } from '../lib/wallTexture'
import { useStore } from '../state/store'
import { GhostButton, PrimaryButton } from './components'
import PlanDialog from './PlanDialog'
import { useUI } from './uiStore'

async function accountId() {
  const status = await authStatus()
  if (!status.available) throw new Error(status.error || '无法连接账号服务')
  if (status.provider !== 'cloud' || !status.user) throw new Error('请先在侧栏登录邮箱账号，再打开云端贴图库')
  return status.user.id
}

function thumbnail(image: HTMLImageElement) {
  const scale = Math.min(1, 160 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法生成贴图缩略图')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', .8)
}

export default function CloudTextures({ surface, label, roomId, texture, preview, onApply, onClose }: {
  surface: TextureSurface; label: string; roomId?: string; texture?: WallTextureRef | null; preview: string
  onApply: (load: () => Promise<{ prepared: WallTextureImage; widthM: number }>, reportError: (message: string) => void) => Promise<boolean>
  onClose: () => void
}) {
  const scopeName = useStore(s => s.home.rooms.find(r => r.id === roomId)?.name ?? '整套默认')
  const toast = useUI(s => s.pushToast)
  const [view, setView] = useState<{ scope: 'shared' | 'mine'; page: number }>({ scope: 'shared', page: 0 })
  const [owner, setOwner] = useState(''), [items, setItems] = useState<CloudTexture[]>([])
  const [loading, setLoading] = useState(true), [working, setWorking] = useState(false)
  const [error, setError] = useState(''), [name, setName] = useState('')
  const [deleting, setDeleting] = useState<CloudTexture | null>(null)
  const locked = useRef(false)
  const draft = useRef<{ id: string; key: string; name: string; widthM: number; owner: string } | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setItems([]); setOwner('')
    void (async () => {
      try {
        const id = await accountId()
        if (!active) return
        const list = await cloudTextureRequest('list', { userId: id, surface, ...view })
        if (active) { setOwner(id); setItems(list) }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : '无法读取云端贴图库')
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => { active = false }
  }, [view, surface])

  const run = async (action: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true; setWorking(true); setError('')
    try { await action() }
    catch (reason) { setError(reason instanceof Error ? reason.message : '云端贴图操作失败') }
    finally { locked.current = false; setWorking(false) }
  }
  const publish = () => run(async () => {
    if (!texture) return
    const trimmed = name.trim()
    if (!draft.current || draft.current.owner !== owner || draft.current.key !== texture.key || draft.current.name !== trimmed || draft.current.widthM !== texture.widthM) {
      draft.current = { id: crypto.randomUUID(), key: texture.key, name: trimmed, widthM: texture.widthM, owner }
    }
    const { data, image } = await loadWallTexture(texture.key)
    await cloudTextureRequest('publish', { userId: owner, id: draft.current.id, name: trimmed, surface, widthM: texture.widthM, data, thumbnail: thumbnail(image) })
    draft.current = null
    toast('贴图已送审'); setName(''); setView({ scope: 'mine', page: 0 })
  })
  const apply = (item: CloudTexture) => run(async () => {
    const applied = await onApply(async () => {
      const downloaded = await cloudTextureRequest('download', { userId: owner, id: item.id })
      const prepared = await readWallTextureImage(downloaded.data)
      if (await accountId() !== owner) throw new Error('登录账号已变化，请重新打开贴图库')
      return { prepared, widthM: downloaded.texture.width_m }
    }, setError)
    if (applied) { toast(`已将“${item.name}”应用到${scopeName}的${label}`); onClose() }
  })
  const remove = () => run(async () => {
    if (!deleting) return
    const { cleanupPending } = await cloudTextureRequest('remove', { userId: owner, id: deleting.id })
    setDeleting(null)
    toast(cleanupPending ? '贴图已移出贴图库，云端文件待清理' : '已删除云端贴图')
    setView({ ...view, page: items.length === 1 ? Math.max(0, view.page - 1) : view.page })
  })
  const busy = working || loading
  return <PlanDialog label="云端贴图库" title={`${label} · 云端贴图库`} className="cloud-project-dialog"
    onDismiss={() => { if (!locked.current) onClose() }}
    actions={deleting ? <>
      <GhostButton disabled={working} onClick={() => setDeleting(null)}>取消</GhostButton>
      <PrimaryButton disabled={working} onClick={() => void remove()}>确认删除</PrimaryButton>
    </> : <GhostButton disabled={working} onClick={onClose}>关闭 Close</GhostButton>}>
    {error && <p className="error-line" role="alert">{error}</p>}
    {deleting ? <p>删除云端贴图“{deleting.name}”？已应用到工程的副本会保留。</p> : <>
      <p>应用到 {scopeName} · {label}</p>
      {texture ? <div className="cloud-project-card">
        <strong>上传当前{label}贴图</strong>
        {preview && <img src={preview} alt={`当前${label}贴图`} width={80} height={64} style={{ objectFit: 'contain' }} />}
        <label>贴图名称<input className="input" aria-label="贴图名称" value={name} maxLength={100} disabled={working}
          onChange={event => setName(event.target.value)} /></label>
        <span className="caption">平铺宽度 {texture.widthM} 米。审核通过后，其他登录用户可使用。</span>
        <PrimaryButton disabled={busy || !owner || !name.trim()} onClick={() => void publish()}>上传当前贴图</PrimaryButton>
      </div> : <p className="caption">要分享自己的图片，请先在“显示”中上传{label}贴图。</p>}
      <div className="btn-row">
        {(['shared', 'mine'] as const).map(scope => {
          const selected = view.scope === scope
          return <button key={scope} type="button" className={`btn ${selected ? 'btn-primary' : 'btn-ghost'}`} disabled={working} aria-pressed={selected}
            onClick={() => setView({ scope, page: 0 })}>{scope === 'shared' ? '共享贴图' : '我的贴图'}</button>
        })}
        <GhostButton disabled={busy} onClick={() => setView({ ...view })}>刷新</GhostButton>
      </div>
      {busy && <p role="status">{working ? '正在处理…' : '正在读取贴图…'}</p>}
      {!busy && owner && !items.length && <p>{view.scope === 'mine' ? '你还没有上传此类贴图。' : '暂无已上架的此类贴图。'}</p>}
      <div className="cloud-model-grid">{items.map(item => <article key={item.id} className="cloud-model-card">
        <img src={item.thumbnail} alt={item.name} width={160} height={160} />
        <strong>{item.name}</strong><span>平铺宽度 {item.width_m} 米</span>
        {view.scope === 'mine' && <span>{modelStates[item.review_status]} {item.review_reason}</span>}
        <GhostButton disabled={busy} onClick={() => void apply(item)}>应用贴图</GhostButton>
        {view.scope === 'mine' && <>
          {['rejected', 'offline'].includes(item.review_status) && <GhostButton disabled={busy} onClick={() => void run(async () => {
            await cloudTextureRequest('review', { userId: owner, id: item.id, revision: item.review_revision, state: 'pending' })
            toast('贴图已重新送审'); setView({ ...view })
          })}>重新送审</GhostButton>}
          <GhostButton disabled={busy} onClick={() => setDeleting(item)}>删除云端贴图</GhostButton>
        </>}
      </article>)}</div>
      {(view.page > 0 || items.length === CLOUD_TEXTURE_PAGE_SIZE) && <div className="btn-row">
        <GhostButton disabled={busy || !view.page} onClick={() => setView({ ...view, page: view.page - 1 })}>上一页</GhostButton>
        <span>第 {view.page + 1} 页</span>
        <GhostButton disabled={busy || items.length < CLOUD_TEXTURE_PAGE_SIZE} onClick={() => setView({ ...view, page: view.page + 1 })}>下一页</GhostButton>
      </div>}
    </>}
  </PlanDialog>
}
