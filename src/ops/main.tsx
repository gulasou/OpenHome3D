import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { authStatus,browserOperations,loginAccount,logoutAccount, type LocalAccount } from '../lib/auth'
import type { Role } from '../lib/operations'
import { readableError,useRemote } from '../ui/OperationsCommon'
import Tickets from '../ui/Tickets'
import { AuditLog,Dashboard,Grants,Materials,Releases,type Tab } from './Panels'
import '../ui/operations.css'

const tabs: {id:Tab;name:string;role:Role}[]=[
  {id:'stats',name:'运营概览',role:'audit'},{id:'models',name:'素材审核',role:'review'},
  {id:'tickets',name:'反馈工单',role:'support'},{id:'releases',name:'版本发布',role:'release'},
  {id:'roles',name:'角色授权',role:'admin'},{id:'audit',name:'操作审计',role:'audit'}]
function Workspace({user}:{user:LocalAccount}) {
  const access=useRemote(async()=>(await browserOperations()).roles(),[user.id])
  const [active,setActive]=useState<Tab>()
  const visible=tabs.filter(t=>access.value?.includes('admin')||access.value?.includes(t.role))
  const tab=visible.find(t=>t.id===active)??visible[0]
  if(!tab)return <section><p role="status">{access.error??''}{!access.error && (access.value?'该账号尚未分配运营岗位。':'正在读取岗位…')}</p><button onClick={access.reload}>刷新权限</button></section>
  return <div className="ops-layout"><nav aria-label="运营栏目">{visible.map(t=><button key={t.id} aria-current={t.id===tab.id?'page':undefined} onClick={()=>setActive(t.id)}>{t.name}</button>)}</nav>
    <main><h2>{tab.name}</h2>{tab.id==='stats'?<Dashboard open={setActive} can={id=>visible.some(t=>t.id===id)}/>:tab.id==='models'?<Materials user={user.id}/>:tab.id==='tickets'?<Tickets staff/>:tab.id==='roles'?<Grants/>:tab.id==='audit'?<AuditLog/>:<Releases/>}</main></div>
}
function App() {
  const account=useRemote(async()=>{const s=await authStatus();if(!s.available)throw new Error(s.error);return s.user},[])
  const [error,setError]=useState(''),[busy,setBusy]=useState(false)
  return <div className="ops-shell"><header className="ops-header"><div><span>OpenHome3D</span><h1>运营后台</h1></div>
    {account.value && <div>{account.value.email} <button disabled={busy} onClick={async()=>{setBusy(true);try{await logoutAccount();account.reload()}catch(e){setError(readableError(e))}finally{setBusy(false)}}}>退出</button></div>}</header>
    {(error||account.error) && <p role="alert">{error||account.error}</p>}
    {account.value?<Workspace key={account.value.id} user={account.value}/>:account.value===null?<form className="ops-form ops-login" onSubmit={async e=>{
      e.preventDefault();const data=new FormData(e.currentTarget);setBusy(true);setError('')
      try{await loginAccount({email:String(data.get('email')),password:String(data.get('password')),remember:false});account.reload()}catch(err){setError(readableError(err))}finally{setBusy(false)}
    }}><h2>运营人员登录</h2><fieldset disabled={busy}><label>账号邮箱<input type="email" name="email" required autoComplete="username"/></label><label>密码<input type="password" name="password" required autoComplete="current-password"/></label><button>登录</button></fieldset></form>:account.error?<button onClick={account.reload}>重试连接</button>:<p>正在连接账号服务…</p>}</div>
}
createRoot(document.getElementById('root')!).render(<App/>)

