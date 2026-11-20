import { useEffect, useState, type DependencyList } from 'react'
export const readableError = (e: unknown) => e instanceof Error ? e.message : String(e)
export function useRemote<T>(read: () => Promise<T>, deps: DependencyList) {
  const [value,setValue] = useState<T>()
  const [error,setError] = useState('')
  const [revision,setRevision] = useState(0)
  useEffect(() => {
    let live = true
    setValue(undefined); setError('')
    void read().then(data => { if(live) setValue(data) }).catch(e => { if(live) setError(readableError(e)) })
    return () => { live=false }
  },[...deps,revision])
  return {value,error,reload:()=>setRevision(n=>n+1)}
}
export function Pager({page,count,onPage,pageSize=20}: {page:number;count:number;onPage:(v:number)=>void;pageSize?:number}) {
  if (!page && count<pageSize) return null
  return <nav className="ops-pager" aria-label="分页"><button disabled={!page} onClick={()=>onPage(page-1)}>上一页</button><span>第 {page+1} 页</span><button disabled={count<pageSize} onClick={()=>onPage(page+1)}>下一页</button></nav>
}
export const localTime = (v: string) => new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})

