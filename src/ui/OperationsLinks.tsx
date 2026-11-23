import { useEffect, useState } from 'react'
import { version as installed } from '../../package.json'
import { clientOperation, DESKTOP_ACCOUNT } from '../lib/auth'
import { downloadUrl, newerVersion, type Release } from '../lib/operations'
import { Pager, useRemote } from './OperationsCommon'
import Tickets from './Tickets'
import PlanDialog from './PlanDialog'
import './operations.css'

const platform = DESKTOP_ACCOUNT?'windows':'web'
const storageKey = 'openhome3d-release-seen-'+platform
function History() {
  const [page,setPage]=useState(0)
  const list=useRemote(()=>clientOperation('versions',{platform,page}),[page])
  return <><p>当前版本 {installed}</p><button onClick={list.reload}>检查更新</button>
    {list.error && <p role="alert">{list.error}</p>}
    {list.value?.length===0 && <p>暂无版本公告</p>}
    {list.value?.map(r=><article className="ops-item" key={r.id}><h3>{r.version}</h3><p className="ops-notes">{r.notes}</p>
      {r.platform==='windows' && downloadUrl(r.url) && <a href={downloadUrl(r.url)} target="_blank" rel="noopener noreferrer">下载安装包</a>}</article>)}
    <Pager page={page} count={list.value?.length??0} onPage={setPage}/>
  </>
}
export default function OperationsLinks() {
  const [view,setView]=useState<'feedback'|'versions'|null>(null),[latest,setLatest]=useState<Release>()
  useEffect(()=>{let active=true
    void clientOperation('versions',{platform}).then(rows=>{
      const r=rows[0];if(active && r && newerVersion(r.version,installed) && localStorage.getItem(storageKey)!==r.id)setLatest(r)
    }).catch(()=>{})
    return ()=>{active=false}
  },[])
  const dismiss=()=>{if(latest)localStorage.setItem(storageKey,latest.id);setLatest(undefined)}
  return <><div className="sb-support"><button className="link-btn" onClick={()=>setView('feedback')}>反馈 / 我的工单</button>
    <button className="link-btn" onClick={()=>{dismiss();setView('versions')}}>版本记录{latest?' · 新版本 '+latest.version:''}</button>
    </div>
    {latest && <div role="status">发现新版本 {latest.version} <button onClick={()=>{dismiss();setView('versions')}}>查看</button> <button onClick={dismiss}>忽略</button></div>}
    {view && <PlanDialog compact title={view==='feedback'?'我的工单':'版本记录'} label={view==='feedback'?'我的工单':'版本记录'} onDismiss={()=>setView(null)} actions={<button className="btn" onClick={()=>setView(null)}>关闭</button>}>
      <div className="ops-content">{view==='feedback'?<Tickets/>:<History/>}</div></PlanDialog>}
  </>
}
