import { useRef, useState } from 'react'
import { authStatus, browserOperations, clientOperation } from '../lib/auth'
import { ticketStates, type Ticket } from '../lib/operations'
import { localTime, Pager, readableError, useRemote } from './OperationsCommon'

function Screenshot({path,index}: {path:string;index:number}) {
  const [url,setUrl]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  return <div>{url ? <img className="ticket-image" alt={'截图 '+(index+1)} src={url}/> :
    <button disabled={busy} onClick={async()=>{setBusy(true);try{setUrl(await clientOperation('picture',{path}));setError('')}catch(e){setError(readableError(e))}finally{setBusy(false)}}}>查看截图 {index+1}</button>}{error && <span role="alert">{error}</span>}</div>
}
function Composer({ticket,user,done}: {ticket?:Ticket;user:string;done:(id:string)=>void}) {
  const [title,setTitle]=useState(''),[body,setBody]=useState(''),[files,setFiles]=useState<File[]>([])
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const ids=useRef({ticket:ticket?.id??crypto.randomUUID(),id:crypto.randomUUID()})
  const input=useRef<HTMLInputElement>(null)
  return <form className="ops-form" onSubmit={async e=>{
    e.preventDefault(); if(busy)return
    setBusy(true);setError('')
    try {
      if(files.length>3 || files.some(f=>f.size>5*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(f.type))) throw new Error('最多 3 张 JPG、PNG 或 WebP，每张最多 5 MB')
      const images=await Promise.all(files.map(file=>new Promise<string>((resolve,reject)=>{
        const reader=new FileReader(); reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('无法读取截图'));reader.readAsDataURL(file)
      })))
      await clientOperation('message',{...ids.current,user,title:ticket?null:title,body,images})
      setBody('');setFiles([]);if(input.current)input.current.value=''
      const saved=ids.current.ticket;ids.current.id=crypto.randomUUID();done(saved)
    } catch(err){setError(readableError(err))}finally{setBusy(false)}
  }}><fieldset disabled={busy}>
    {!ticket && <label>标题<input required maxLength={160} value={title} onChange={e=>setTitle(e.target.value)}/></label>}
    <label>{ticket?'回复内容':'问题说明'}<textarea required maxLength={4000} value={body} onChange={e=>setBody(e.target.value)}/></label>
    <label>截图（最多 3 张，每张 5 MB）<input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={e=>{ids.current.id=crypto.randomUUID();setFiles(Array.from(e.target.files??[]))}}/></label>
    <button disabled={!body.trim() || (!ticket && !title.trim())}>{busy?'提交中…':ticket?'发送回复':'提交工单'}</button>
  </fieldset>{error && <p role="alert">{error}</p>}</form>
}
function Thread({ticket,user,staff,changed}: {ticket:Ticket;user:string;staff:boolean;changed:()=>void}) {
  const [page,setPage]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const list=useRemote(()=>clientOperation('messages',{id:ticket.id,page}),[ticket.id,page,ticket.updated_at])
  const action=async (kind:'claim'|'close')=>{
    setBusy(true);setError('');try{await (await browserOperations()).assign(ticket.id,kind);changed()}catch(e){setError(readableError(e))}finally{setBusy(false)}
  }
  return <><h3>{ticket.title}</h3><p>{ticketStates[ticket.state]}{ticket.assignee===user?' · 由我处理':''}</p>
    {staff && ticket.state==='open' && <button disabled={busy} onClick={()=>void action('claim')}>认领工单</button>}
    {staff && ticket.state==='working' && ticket.assignee===user && <button disabled={busy} onClick={()=>void action('close')}>关闭工单</button>}
    {(error||list.error) && <p role="alert">{error||list.error}</p>}
    {list.value?.slice().reverse().map(m=><article className="ops-item" key={m.id}><b>{m.staff?'客服':'提交人'}</b> <small>{localTime(m.created_at)}</small><p className="ops-notes">{m.body}</p>
      {m.files.map((path,i)=><Screenshot key={path} path={path} index={i}/>)}</article>)}
    <Pager page={page} count={list.value?.length??0} onPage={setPage}/>
    {ticket.state!=='closed' && (ticket.owner_id===user || (staff && ticket.assignee===user)) && <Composer ticket={ticket} user={user} done={()=>{setPage(0);list.reload();changed()}}/>}
  </>
}
export default function Tickets({staff=false}: {staff?:boolean}) {
  const [page,setPage]=useState(0),[selected,select]=useState<Ticket|null>(null),[creating,setCreating]=useState(false)
  const identity=useRemote(async()=>{const s=await authStatus();if(!s.available||!s.user||s.provider!=='cloud')throw new Error(s.error||'请先在编辑器侧栏登录邮箱账号，再打开我的工单');return s.user.id},[])
  const user=identity.value
  const list=useRemote(async()=>user?clientOperation('tickets',{staff,page}):[],[staff,page,user])
  const current=selected && (list.value?.find(t=>t.id===selected.id)??selected)
  if(!user)return <p role="status">{identity.error||'正在检查账号…'}</p>
  if(creating)return <><button onClick={()=>setCreating(false)}>返回工单列表</button><Composer user={user} done={()=>{setCreating(false);setPage(0);list.reload()}}/></>
  if(current)return <><button onClick={()=>{select(null);list.reload()}}>返回工单列表</button><Thread key={current.id} ticket={current} user={user} staff={staff} changed={list.reload}/></>
  return <><div className="ops-actions">{!staff && <button onClick={()=>setCreating(true)}>新建工单</button>}<button onClick={list.reload}>刷新工单</button></div>
    {list.error && <p role="alert">{list.error}</p>}
    {list.value?.length===0 && <p>暂无工单</p>}
    {list.value?.map(t=><button className="ticket-row" key={t.id} onClick={()=>select(t)}><strong>{t.title}</strong><span>{ticketStates[t.state]} · {localTime(t.updated_at)}</span></button>)}
    <Pager page={page} count={list.value?.length??0} onPage={setPage}/>
  </>
}
