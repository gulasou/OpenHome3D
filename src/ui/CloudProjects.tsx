import { useRef, useState } from 'react'
import { authStatus, CLOUD_ACCOUNT, listCloudProjects, downloadCloudProject, saveCloudProject, renameCloudProject, deleteCloudProject } from '../lib/auth'
import { CLOUD_PROJECT_PAGE_SIZE, type CloudProject } from '../lib/cloudProjects'
import { exportCompleteProject, importCompleteProject } from '../lib/projectPackage'
import { useStore } from '../state/store'
import { useUI } from './uiStore'
import { GhostButton, PrimaryButton } from './components'
import PlanDialog from './PlanDialog'

type Action = { kind: 'save' | 'rename' | 'delete'; project?: CloudProject } | { kind: 'open'; project: CloudProject; json: string }

export default function CloudProjects() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [userId, setUserId] = useState<string | null>(null)
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [page, setPage] = useState(0)
  const [action, setAction] = useState<Action | null>(null)
  const [title, setTitle] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const locked = useRef(false)
  const toast = useUI(s => s.pushToast)
  const run = async (operation: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true; setBusy(true); setError(''); setNotice('')
    try { await operation() }
    catch (reason) { setError(reason instanceof Error ? reason.message : '云端工程操作失败，本机工程仍保留') }
    finally { locked.current = false; setBusy(false) }
  }
  const requireAccount = async () => {
    const status = await authStatus()
    if (!CLOUD_ACCOUNT || status.provider !== 'cloud' || !status.user) throw new Error('请先在侧栏“邮箱登录 / 注册”登录在线账号，再打开云端工程')
    if (userId && status.user.id !== userId) throw new Error('登录账号已变化，请关闭后重新打开云端工程')
    return status.user.id
  }
  const load = async (nextPage: number, id: string) => {
    const rows = await listCloudProjects({ userId: id, page: nextPage })
    setProjects(rows); setPage(nextPage)
  }
  const show = (saving: boolean) => {
    setOpen(true); setProjects([]); setUserId(null); setPage(0); setAction(null)
    void run(async () => {
      const status = await authStatus()
      if (!CLOUD_ACCOUNT || status.provider !== 'cloud' || !status.user) throw new Error('请先在侧栏“邮箱登录 / 注册”登录在线账号，再打开云端工程')
      setUserId(status.user.id)
      if (saving) { setTitle(`我的工程 ${useStore.getState().seed.toLowerCase()}`); setAction({ kind: 'save' }) }
      else await load(0, status.user.id)
    })
  }
  const dismiss = () => { if (!locked.current) { setOpen(false); setAction(null); setProjects([]); setUserId(null) } }
  const choose = (kind: 'save' | 'rename' | 'delete', project: CloudProject) => { setAction({ kind, project }); setTitle(project.title); setError(''); setNotice('') }
  const submit = () => run(async () => {
    if (!action) return
    const id = await requireAccount()
    if (action.kind === 'save') {
      const json = await exportCompleteProject()
      const result = await saveCloudProject({ userId: id, title, json, id: action.project?.id, revision: action.project?.revision })
      toast('工程已保存到云端（含全部装修方案和引用资源）')
      setAction(null); await load(0, id)
      if (result.cleanupPending) setNotice('工程已保存。旧文件暂未清理，可能继续占用存储空间。')
    } else if (action.kind === 'open') {
      await importCompleteProject(action.json)
      toast('云端工程已打开，可撤销'); setOpen(false); setAction(null)
    } else if (action.kind === 'rename') {
      await renameCloudProject({ userId: id, id: action.project!.id, title, revision: action.project!.revision })
      setAction(null); await load(page, id); toast('云端工程已重命名')
    } else {
      const result = await deleteCloudProject({ userId: id, id: action.project!.id, revision: action.project!.revision })
      setAction(null); await load(page, id); toast('云端工程已删除，本机工程保留')
      if (result.cleanupPending) setNotice('工程已从列表删除，文件暂未清理，可能继续占用存储空间。')
    }
  })
  const confirmation = action?.kind === 'save' ? action.project ? '确认覆盖保存' : '保存到云端' : action?.kind === 'open' ? '确认打开工程' : action?.kind === 'rename' ? '确认重命名' : '确认删除云端工程'
  return <>
    <div className="sb-tools cloud-project-entry">
      <button type="button" className="link-btn" onClick={() => show(true)}>保存到云端 Cloud save</button>
      <button type="button" className="link-btn" onClick={() => show(false)}>我的云端工程 My projects</button>
    </div>
    {open && <PlanDialog title="云端工程 Cloud projects" label="云端工程" onDismiss={dismiss} className="cloud-project-dialog" actions={<>
      <GhostButton disabled={busy} onClick={dismiss}>关闭 Close</GhostButton>
      {action && <><GhostButton disabled={busy} onClick={() => { setAction(null); setError(''); if (userId) void run(() => load(page, userId)) }}>返回列表 Back</GhostButton>
        <PrimaryButton disabled={busy || !userId || (['save', 'rename'].includes(action.kind) && !title.trim())} onClick={() => void submit()}>{confirmation}</PrimaryButton></>}
    </>}>
      <p className="caption">仅保存到你当前登录的账号；工程含家具模型、贴图和装修方案，单个完整工程最大 50 MB。AI 密钥和渲染历史不上传。</p>
      {busy && <p role="status">正在处理云端工程，请等待…</p>}
      {error && <p className="error-line" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {action ? <div className="cloud-project-action">
        <strong>{action.kind === 'save' ? action.project ? `覆盖云端工程：${action.project.title}` : '新建云端工程' : action.project?.title}</strong>
        {['save', 'rename'].includes(action.kind) && <label className="lbl">工程名称<input className="input" aria-label="云端工程名称" maxLength={80} value={title} disabled={busy} onChange={e => setTitle(e.target.value)} /></label>}
        {action.kind === 'save' && <p>将上传当前完整工程。{action.project ? '确认后替换这个云端工程的内容；其他设备的更新不会被静默覆盖。' : '现有云端工程不会被覆盖。'}</p>}
        {action.kind === 'open' && <p>确认后将替换本机当前工程及全部装修方案，可撤销。取消不会改变当前工程。</p>}
        {action.kind === 'delete' && <p>确认后永久删除这份云端工程；此操作不能撤销。本机已打开的工程及下载文件保留。</p>}
        {action.kind === 'rename' && <p>只修改云端名称，不改变本机工程。</p>}
      </div> : <>
        <GhostButton disabled={busy || !userId} onClick={() => { if (userId) void run(() => load(page, userId)) }}>刷新列表 Refresh</GhostButton>
        {!busy && userId && !projects.length && !error && <p>暂无云端工程。先打开本机工程，再点击“保存到云端”。</p>}
        <div className="cloud-project-list">{projects.map(project => <article key={project.id} className="cloud-project-card">
          <strong>{project.title}</strong>
          <span className="caption">{new Date(project.updated_at).toLocaleString()} · {(project.byte_size / 1024 / 1024).toFixed(2)} MB · 版本 {project.revision}</span>
          <div className="btn-row">
            <GhostButton disabled={busy} onClick={() => void run(async () => {
              const id = await requireAccount()
              const downloaded = await downloadCloudProject({ userId: id, id: project.id })
              setAction({ kind: 'open', ...downloaded })
            })}>打开 Open</GhostButton>
            <GhostButton disabled={busy} onClick={() => choose('save', project)}>保存到此工程</GhostButton>
            <GhostButton disabled={busy} onClick={() => choose('rename', project)}>重命名 Rename</GhostButton>
            <GhostButton disabled={busy} onClick={() => choose('delete', project)}>删除 Delete</GhostButton>
          </div>
        </article>)}</div>
        {!!userId && <div className="btn-row">
          <GhostButton disabled={busy || page === 0} onClick={() => void run(() => load(page - 1, userId))}>上一页</GhostButton>
          <span>第 {page + 1} 页</span>
          <GhostButton disabled={busy || projects.length < CLOUD_PROJECT_PAGE_SIZE} onClick={() => void run(() => load(page + 1, userId))}>下一页</GhostButton>
        </div>}
      </>}
    </PlanDialog>}
  </>
}
