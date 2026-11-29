import { useEffect, useRef, useState } from 'react'
import { authStatus, CLOUD_ACCOUNT, cloudModelRequest, clientOperation } from '../lib/auth'
import { modelStates } from '../lib/operations'
import { CLOUD_MODEL_PAGE_SIZE, type CloudModel } from '../lib/cloudModels'
import { packCloudModel, installCloudModel } from '../lib/cloudModelAssets'
import { useStore } from '../state/store'
import { useUI } from './uiStore'
import { getThumbnail } from '../lib/thumbnails'
import type { ModelDef } from '../models/registry'
import { GhostButton, PrimaryButton, useInView } from './components'
import { TYPE_LABELS } from './labels'
import PlanDialog from './PlanDialog'

const allModelsFilter = { search: '', category: '' }

function LocalModelCard({ model, disabled, onPublish }: { model: ModelDef; disabled: boolean; onPublish: () => void }) {
  const { ref, inView } = useInView<HTMLDivElement>()
  const [thumbnail, setThumbnail] = useState('')
  useEffect(() => {
    if (!inView) return
    let alive = true
    void getThumbnail(model).then(url => { if (alive) setThumbnail(url) })
    return () => { alive = false }
  }, [model, inView])
  return <article className="cloud-model-card local-model-card">
    <div ref={ref} className="cloud-model-thumbnail">{thumbnail && <img src={thumbnail} alt={model.name} width={160} height={160} />}</div>
    <strong>{model.name}</strong>
    <GhostButton disabled={disabled} onClick={onPublish}>发布到云端 Publish</GhostButton>
  </article>
}

export default function CloudModels({ onDownloaded }: { onDownloaded: () => void }) {
  const uploads = useStore(s => s.uploads)
  const toast = useUI(s => s.pushToast)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [owner, setOwner] = useState('')
  const [items, setItems] = useState<CloudModel[]>([])
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState(allModelsFilter)
  const [page, setPage] = useState(0)
  const [deleting, setDeleting] = useState<CloudModel | null>(null)
  const locked = useRef(false)
  const draft = useRef<{ modelId: string; id: string; json: string; thumbnail: string } | null>(null)
  const run = async (operation: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true; setBusy(true); setError(''); setNotice('')
    try { await operation() }
    catch (reason) { setError(reason instanceof Error ? reason.message : '云端模型操作失败') }
    finally { locked.current = false; setBusy(false) }
  }
  const account = async () => {
    const status = await authStatus()
    if (!status.available) throw new Error(status.error || '无法连接账号服务')
    if (status.provider !== 'cloud' || !status.user) throw new Error('请先在侧栏“邮箱登录 / 注册”登录，再打开云端模型库')
    if (owner && owner !== status.user.id) throw new Error('登录账号已变化，请关闭后重新打开模型库')
    return status.user.id
  }
  const load = async (id: string, nextPage: number, nextFilters = filters) => {
    const models = await cloudModelRequest('list', { userId: id, page: nextPage, ...nextFilters })
    setItems(models); setPage(nextPage); setFilters(nextFilters)
  }
  const applyFilters = (category: string) => run(async () => load(await account(), 0, { search, category }))
  const show = () => {
    setOpen(true); setOwner(''); setItems([]); setSearch(''); setFilters(allModelsFilter); setPage(0); setDeleting(null); draft.current = null
    void run(async () => {
      const status = await authStatus()
      if (!status.available) throw new Error(status.error || '无法连接账号服务')
      if (status.provider !== 'cloud' || !status.user) throw new Error('请先在侧栏“邮箱登录 / 注册”登录，再打开云端模型库')
      setOwner(status.user.id); await load(status.user.id, 0, allModelsFilter)
    })
  }
  const dismiss = () => { if (!locked.current) { setOpen(false); draft.current = null } }
  const publish = (modelId: string) => run(async () => {
    const userId = await account()
    if (!draft.current || draft.current.modelId !== modelId) {
      draft.current = { modelId, id: crypto.randomUUID(), ...await packCloudModel(modelId) }
    }
    const { id, json, thumbnail } = draft.current
    await cloudModelRequest('publish', { userId, id, json, thumbnail })
    draft.current = null
    toast('模型已送审，可在云端模型库查看状态')
    await load(userId, 0)
  })
  const download = (model: CloudModel) => run(async () => {
    const userId = await account()
    const { json } = await cloudModelRequest('download', { userId, id: model.id })
    await account()
    const def = await installCloudModel(model.id, json)
    toast(`已加入本机模型库：${def.name}`)
    setOpen(false); onDownloaded()
  })
  const remove = () => run(async () => {
    if (!deleting) return
    const result = await cloudModelRequest('remove', { userId: await account(), id: deleting.id })
    setDeleting(null); toast('云端模型已删除，已下载的模型保留')
    await load(owner, page)
    if (result.cleanupPending) setNotice('模型已下架，文件清理暂未完成，可能继续占用云端存储。')
  })
  if (!CLOUD_ACCOUNT) return null
  return <>
    <GhostButton onClick={show}>云端模型库 Cloud models</GhostButton>
    {open && <PlanDialog title="云端模型库 Cloud models" label="云端模型库" onDismiss={dismiss} actions={<>
      <GhostButton disabled={busy} onClick={dismiss}>关闭 Close</GhostButton>
      {deleting && <><GhostButton disabled={busy} onClick={() => setDeleting(null)}>取消 Cancel</GhostButton>
        <PrimaryButton disabled={busy} onClick={() => void remove()}>确认删除云端模型</PrimaryButton></>}
    </>}>
      <p className="caption">审核通过后，登录用户可使用共享模型、材质、尺寸及壁挂设置。参考照片留在本机。单个模型包最大 50 MB。</p>
      {error && <p className="error-line" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">正在处理，请稍候…</p>}
      {deleting ? <p>确认删除“{deleting.name}”？其他用户已下载的副本和已保存工程会保留。</p> : <>
        <details className="cloud-local-models">
          <summary>本机模型 Local models（{uploads.length}）</summary>
          <div className="cloud-model-grid">{uploads.map(model => <LocalModelCard key={model.id} model={model} disabled={busy || !owner} onPublish={() => void publish(model.id)} />)}</div>
          {!uploads.length && <p className="caption">先在“上传模型”中添加文件，再到这里发布。</p>}
        </details>
        <details className="cloud-shared-models" open>
          <summary>云端共享 Shared models</summary>
          <form className="btn-row cloud-model-filters" onSubmit={e => { e.preventDefault(); if (owner) void applyFilters(filters.category) }}>
            <select className="input" aria-label="云端模型分类" value={filters.category} disabled={busy || !owner} onChange={e => void applyFilters(e.target.value)}>
              <option value="">全部分类 All</option>
              {Object.entries(TYPE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <input className="input" aria-label="搜索云端模型" placeholder="搜索云端模型" maxLength={100} disabled={busy} value={search} onChange={e => setSearch(e.target.value)} />
            <GhostButton type="submit" disabled={busy || !owner}>搜索 / 刷新</GhostButton>
          </form>
          <div className="cloud-model-grid">{items.map(model => <article className="cloud-model-card shared-model-card" key={model.id}>
            <img src={model.thumbnail} alt={model.name} width={160} height={160} />
            <strong>{model.name}</strong>
            <span>{modelStates[model.review_status]} {model.review_reason}</span>
            {model.owner_id === owner && ['offline','rejected'].includes(model.review_status) && <GhostButton disabled={busy} onClick={() => void run(async () => {
              await account(); await clientOperation('resubmit',{id:model.id,revision:model.review_revision}); await load(owner,page)
            })}>重新送审</GhostButton>}
            <span className="caption">{(model.byte_size / 1024 / 1024).toFixed(1)} MB{model.owner_id === owner ? ' · 我上传的' : ''}</span>
            <GhostButton disabled={busy} onClick={() => void download(model)}>{uploads.some(def => def.id === `upload:${model.id}`) ? '使用本机副本' : '添加到本机模型库'}</GhostButton>
            {model.owner_id === owner && <GhostButton disabled={busy} onClick={() => setDeleting(model)}>删除云端模型</GhostButton>}
          </article>)}</div>
          {!busy && owner && !items.length && <p>没有找到模型</p>}
          <div className="btn-row">
            <GhostButton disabled={busy || !owner || page === 0} onClick={() => void run(async () => load(await account(), page - 1))}>上一页</GhostButton>
            <span>第 {page + 1} 页</span>
            <GhostButton disabled={busy || !owner || items.length < CLOUD_MODEL_PAGE_SIZE} onClick={() => void run(async () => load(await account(), page + 1))}>下一页</GhostButton>
          </div>
        </details>
      </>}
    </PlanDialog>}
  </>
}
