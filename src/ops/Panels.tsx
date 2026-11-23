import { lazy, Suspense, useState } from 'react'
import ActivityTrend, {type TrendMetric} from './ActivityTrend'
import { browserOperations, cloudTextureRequest } from '../lib/auth'
import { CLOUD_TEXTURE_PAGE_SIZE, type CloudTexture } from '../lib/cloudTextures'
import { downloadUrl, modelStates, roles, type Stats,type ModelState,type ReviewedModel,type Audit,type Role,type Assignment,type Release } from '../lib/operations'
import { localTime, Pager, readableError, useRemote } from '../ui/OperationsCommon'
const Preview=lazy(()=>import('./ModelPreview'))
export type Tab='stats'|'models'|'tickets'|'releases'|'roles'|'audit'
const actions:Record<string,string>={'role.grant':'授权','role.revoke':'撤权','model.submit':'提交模型','model.pending':'重新送审','model.published':'审核通过','model.rejected':'审核驳回','model.offline':'模型下架','ticket.claim':'认领工单','ticket.reply':'客服回复','ticket.close':'关闭工单','release.publish':'发布版本','release.withdraw':'撤回版本'}
Object.assign(actions, {'texture.submit':'提交贴图','texture.pending':'贴图重新送审','texture.published':'贴图审核通过','texture.rejected':'贴图审核驳回','texture.offline':'贴图下架','texture.delete':'删除贴图'})
function useList<T>(view:string,filter:Record<string,string>={}) {
  const [page,setPage]=useState(0)
  const result=useRemote(async()=>(await browserOperations()).list<T>(view,page,filter),[view,page,JSON.stringify(filter)])
  return {...result,page,setPage}
}
function useAction(refresh:()=>void) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  return {busy,error,clearError:()=>setError(''),run:async(action:()=>Promise<unknown>)=>{
    if(busy)return
    setBusy(true);setError('')
    try{await action();refresh()}catch(e){setError(readableError(e))}finally{setBusy(false)}
  }}
}
function Status({error,loading}:{error:string;loading?:boolean}) {
  return error?<p role="alert">{error}</p>:loading?<p role="status">正在加载…</p>:null
}
function TexturePreview({user,id}:{user:string;id:string}) {
  const image=useRemote(async()=>(await cloudTextureRequest('download',{userId:user,id})).data,[user,id])
  return <>{image.value && <img className="ops-texture-preview" src={image.value} alt="送审贴图原图"/>}
    <Status error={image.error} loading={!image.value}/>{image.error && <button onClick={image.reload}>重试预览</button>}</>
}
export function Materials({user}:{user:string}) {
  const [kind,setKind]=useState<'model'|'texture'>('model')
  const textures=kind==='texture',label=textures?'贴图':'模型'
  const pageSize=textures?CLOUD_TEXTURE_PAGE_SIZE:20
  const [state,setState]=useState<ModelState>('pending'),[selected,select]=useState(''),[reason,setReason]=useState('')
  const [page,setPage]=useState(0)
  const [bulkResult,setBulkResult]=useState('')
  const fetchPage=async(index:number)=>textures
    ? cloudTextureRequest('list',{userId:user,scope:'review',page:index,state})
    : (await browserOperations()).list<ReviewedModel>('models',index,{state})
  const list=useRemote(()=>fetchPage(page),[user,textures,state,page])
  const resetSelection=()=>{select('');setReason('')}
  const act=useAction(()=>{resetSelection();list.reload()})
  type ReviewTarget=Pick<ReviewedModel|CloudTexture,'id'|'review_revision'>
  const review=async(m:ReviewTarget,next:ModelState,reviewReason:string)=>textures
    ? cloudTextureRequest('review',{userId:user,id:m.id,revision:m.review_revision,state:next,reason:reviewReason})
    : (await browserOperations()).review(m.id,m.review_revision,next,reviewReason)
  const decide=(m:ReviewTarget,next:ModelState)=>act.run(async()=>{
    setBulkResult('')
    await review(m,next,reason)
  })
  const approveAll=()=>act.run(async()=>{
    setBulkResult('')
    // Collect every page before approvals change the pending list's offsets.
    const pending=new Map<string,ReviewTarget>()
    for (let index=0;;index++) {
      const rows=await fetchPage(index)
      for (const {id,review_revision} of rows) pending.set(id,{id,review_revision})
      if (rows.length<pageSize) break
    }
    if (!pending.size) {setPage(0);return}
    if (!confirm(`确认通过并上架全部 ${pending.size} 个待审${label}（含其他分页）？`)) return
    let approved=0,firstError=''
    for (const item of pending.values()) {
      try {await review(item,'published','');approved++}
      catch (error) {firstError ||= readableError(error)}
    }
    setPage(0)
    const failed=pending.size-approved
    if (failed) {
      resetSelection()
      list.reload()
      throw new Error(`已通过 ${approved} 个${label}，${failed} 个未能通过。首个错误：${firstError}`)
    }
    setBulkResult(`已通过并上架 ${approved} 个${label}`)
  })
  const changeFilter=()=>{resetSelection();act.clearError();setBulkResult('');setPage(0)}
  return <><label>素材类型 <select value={kind} disabled={act.busy} onChange={e=>{setKind(e.target.value as typeof kind);setState('pending');changeFilter()}}>
    <option value="model">模型</option><option value="texture">贴图</option></select></label>
    <div className="ops-actions"><label>审核状态 <select value={state} disabled={act.busy} onChange={e=>{setState(e.target.value as ModelState);changeFilter()}}>{Object.entries(modelStates).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><button disabled={act.busy} onClick={list.reload}>刷新</button>
      {state==='pending' && <button className="ops-approve" disabled={act.busy || !list.value || (!page && !list.value.length)} onClick={()=>void approveAll()}>{act.busy?'处理中…':'全部通过'}</button>}
    </div>
    {bulkResult && <p role="status">{bulkResult}</p>}
    <Status error={act.error||list.error} loading={!list.value}/>{list.value?.length===0 && <p>当前状态暂无{label}</p>}
    {list.value?.map(m=><article className="ops-item" key={m.id}><div className="model-heading"><img src={m.thumbnail} alt="" width="80" height="80"/><div><strong>{m.name}</strong><p>{'surface' in m ? {wall:'墙面',floor:'地板',ceiling:'天花板'}[m.surface]+' · '+m.width_m+' 米' : m.category} · {(m.byte_size/1048576).toFixed(1)} MB</p></div>
      <button aria-expanded={selected===m.id} onClick={()=>{select(selected===m.id?'':m.id);setReason('')}}>{selected===m.id?'收起':'查看'+label}</button></div>
      {m.review_reason && <p>上次原因 · {m.review_reason}</p>}
      {selected===m.id && <>{textures?<TexturePreview id={m.id} user={user}/>:<Suspense fallback={<p>正在打开预览…</p>}><Preview id={m.id} user={user}/></Suspense>}
      <fieldset disabled={act.busy} className="ops-form">{['pending','published'].includes(state) && <label>审核原因（驳回或下架必填）<input value={reason} maxLength={500} onChange={e=>setReason(e.target.value)}/></label>}
      <div className="ops-actions">{state==='pending'?<><button className="ops-approve" onClick={()=>void decide(m,'published')}>通过并上架</button><button disabled={!reason.trim()} onClick={()=>void decide(m,'rejected')}>驳回</button></>:state==='published'?<button disabled={!reason.trim()} onClick={()=>void decide(m,'offline')}>下架{label}</button>:<button onClick={()=>void decide(m,'pending')}>重新送审</button>}</div></fieldset></>}
    </article>)}<Pager page={page} pageSize={pageSize} count={list.value?.length??0} onPage={next=>{if(!act.busy)setPage(next)}}/>
  </>
}
export function Grants() {
  const list=useList<Assignment>('roles'),act=useAction(list.reload)
  const [email,setEmail]=useState(''),[role,setRole]=useState<Role>('review')
  return <><form className="ops-form" onSubmit={e=>{e.preventDefault();void act.run(async()=>(await browserOperations()).grant(email,role,true))}}><fieldset disabled={act.busy}>
    <label>已验证账号邮箱<input type="email" value={email} required onChange={e=>setEmail(e.target.value)}/></label>
    <label>授予岗位<select value={role} onChange={e=>setRole(e.target.value as Role)}>{Object.entries(roles).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><button>授予权限</button></fieldset></form>
    <Status error={act.error||list.error} loading={!list.value}/>{list.value?.map(r=><article className="ops-item" key={r.user_id}><strong>{r.email}</strong><div className="ops-actions">{r.roles.map(k=><button disabled={act.busy} key={k} onClick={()=>{if(confirm('撤销 '+r.email+' 的'+roles[k]+'权限？'))void act.run(async()=>(await browserOperations()).grant(r.email,k,false))}}>撤销{roles[k]}</button>)}</div></article>)}
    <Pager {...list} count={list.value?.length??0} onPage={list.setPage}/></>
}
export function Releases() {
  const [platform,setPlatform]=useState('windows'),[version,setVersion]=useState(''),[url,setUrl]=useState(''),[notes,setNotes]=useState(''),[preview,setPreview]=useState(false)
  const list=useList<Release>('releases'),act=useAction(list.reload)
  return <><form className="ops-form" onSubmit={e=>{e.preventDefault();setPreview(true)}}><fieldset disabled={preview||act.busy}>
    <label>适用端<select value={platform} onChange={e=>setPlatform(e.target.value)}><option value="windows">Windows</option><option value="web">网页版</option></select></label>
    <label>版本号<input required pattern="(0|[1-9][0-9]{0,5})([.](0|[1-9][0-9]{0,5})){2}" placeholder="例如 0.3.0" value={version} onChange={e=>setVersion(e.target.value)}/></label>
    {platform==='windows' && <label>安装包下载地址<input required type="url" pattern="https://.+" maxLength={2048} value={url} onChange={e=>setUrl(e.target.value)}/></label>}
    <label>更新说明<textarea required maxLength={4000} value={notes} onChange={e=>setNotes(e.target.value)}/></label><button>预览公告</button></fieldset></form>
    {preview && <article className="ops-item"><h3>{platform==='windows'?'Windows':'网页版'} · {version}</h3><p className="ops-notes">{notes}</p>{platform==='windows' && <p>{url}</p>}<div className="ops-actions"><button disabled={act.busy} onClick={()=>setPreview(false)}>继续编辑</button>
      <button disabled={act.busy || (platform==='windows' && !downloadUrl(url))} onClick={()=>void act.run(async()=>{await (await browserOperations()).release(version,platform,notes,platform==='windows'?url:'');setPreview(false);setVersion('');setNotes('');setUrl('')})}>确认发布</button></div></article>}
    <Status error={act.error||list.error} loading={!list.value}/>{list.value?.map(r=><article className="ops-item" key={r.id}><b>{r.platform} · {r.version}</b> · {r.withdrawn?'已撤回':'已发布'}<p className="ops-notes">{r.notes}</p>{!r.withdrawn && <button disabled={act.busy} onClick={()=>{if(confirm('撤回 '+r.version+' 的公告？'))void act.run(async()=>(await browserOperations()).withdraw(r.id))}}>撤回公告</button>}</article>)}
    <Pager {...list} count={list.value?.length??0} onPage={list.setPage}/></>
}
export function AuditLog() {
  const [filter,setFilter]=useState({actor:'',action:'',from:'',to:''}),[draft,setDraft]=useState(filter)
  const list=useList<Audit>('audit',filter)
  return <><form className="ops-filters" onSubmit={e=>{e.preventDefault();list.setPage(0);setFilter({...draft});list.reload()}}>
    <label>操作者邮箱或 ID<input value={draft.actor} onChange={e=>setDraft({...draft,actor:e.target.value})}/></label>
    <label>动作<select value={draft.action} onChange={e=>setDraft({...draft,action:e.target.value})}><option value="">全部</option>{Object.entries(actions).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <label>开始日期<input type="date" max={draft.to||undefined} value={draft.from} onChange={e=>setDraft({...draft,from:e.target.value})}/></label>
    <label>结束日期<input type="date" min={draft.from||undefined} value={draft.to} onChange={e=>setDraft({...draft,to:e.target.value})}/></label><button>查询</button></form>
    <Status error={list.error} loading={!list.value}/>{list.value?.length===0 && <p>没有符合条件的记录</p>}{list.value?.map(a=><article className="ops-item" key={a.id}><strong>{actions[a.action]??a.action}</strong> · {localTime(a.at)}<p>{a.email||a.actor} · {a.detail}</p><small>对象 {a.target}</small></article>)}<Pager {...list} count={list.value?.length??0} onPage={list.setPage}/></>
}
export function Dashboard({open,can}:{open:(tab:Tab)=>void;can:(tab:Tab)=>boolean}) {
  const [days,setDays]=useState(7),data=useRemote(async()=>(await browserOperations()).stats(days),[days])
  const s=data.value
  const [metric,setMetric]=useState<TrendMetric>('accounts')
  const labels:Partial<Record<keyof Stats,string>>={accounts:'新增账号',models:'素材送审',approved:'通过上架',rejected:'已驳回',offline:'下架次数',tickets:'新建工单',closed:'已关闭工单'}
  return <><div className="ops-actions"><label>统计周期 <select value={days} onChange={e=>setDays(+e.target.value)}><option value={7}>近 7 天</option><option value={30}>近 30 天</option></select></label><button onClick={data.reload}>刷新</button></div>
    <Status error={data.error} loading={!s}/>{s && <><div className="ops-metrics">{Object.entries(labels).map(([key,label])=><div key={key}><span>{label}</span><strong>{String(s[key as keyof Stats])}</strong></div>)}</div>
    <ActivityTrend daily={s.daily} metric={metric} setMetric={setMetric}/>
    <div className="ops-actions"><button disabled={!can('models')} onClick={()=>open('models')}>待审模型 · {s.pending}</button><button disabled={!can('tickets')} onClick={()=>open('tickets')}>待处理工单 · {s.open}</button></div>
    <h3>远程 AI 任务</h3><table><thead><tr>{['任务','成功','失败','取消','成功率'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{['understand','render'].map(k=>{const ok=s.ai[k+'_succeeded']??0,fail=s.ai[k+'_failed']??0;return <tr key={k}><th>{k==='understand'?'户型识别':'图像渲染'}</th><td>{ok}</td><td>{fail}</td><td>{s.ai[k+'_cancelled']??0}</td><td>{ok+fail?(100*ok/(ok+fail)).toFixed(1)+'%':'暂无数据'}</td></tr>})}</tbody></table>
    <p>按北京时间及任务创建日汇总。完整采集始于 {localTime(s.since)}，此前仅包含迁移时仍保留的记录。</p></>}</>
}
