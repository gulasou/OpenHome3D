import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { accountService } from './account-service.mjs'

/** Real PostgreSQL/RLS behind the SDK wire protocol; no remote requests or email. */
export async function remoteAiService() {
  const auth = accountService({ codeLength:8 }), db = new PGlite(), files = new Map()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb,unique(bucket_id,name));
    create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
    alter table storage.objects enable row level security;
    grant usage on schema public,auth,storage to anon,authenticated,service_role;
    grant select,insert,update,delete on storage.objects to anon,authenticated,service_role;`)
  const migration = await readFile(new URL('../../docs/remote-ai.sql',import.meta.url),'utf8')
  await db.exec(migration); await db.exec(migration)
  await db.exec(`create policy unrelated_broad_storage on storage.objects for all to public using(true) with check(true);
    create policy unrelated_broad_jobs on public.home3d_ai_jobs for all to public using(true) with check(true);`)
  let queue = Promise.resolve(), loseSubmit = false
  const serialized = operation => {
    const result = queue.then(operation); queue = result.catch(()=>{}); return result
  }
  const response = (value,status=200) => new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json','x-supabase-api-version':'2024-01-01'}})
  const fetch = async (input,init={}) => {
    const url = new URL(String(input)), method = init.method ?? 'GET'
    if(url.pathname.startsWith('/auth/'))return auth.fetch(input,init)
    return serialized(async()=>{
      const headers=new Headers(init.headers), admin=headers.get('apikey')==='sb_secret_worker-fixture'
      const owner=auth.sessions.get(headers.get('authorization')?.replace('Bearer ',''))?.user.id
      try {
        await db.exec('reset role')
        const uploadRoute = method==='POST' && url.pathname.match(/^\/storage\/v1\/object\/([^/]+)\//)
        const uploadBucket = uploadRoute && (await db.query('select file_size_limit,allowed_mime_types from storage.buckets where id=$1',[uploadRoute[1]])).rows[0]
        if(owner)await db.query('insert into auth.users values($1,now()) on conflict(id) do nothing',[owner])
        await db.exec(`set role ${admin?'service_role':owner?'authenticated':'anon'}`)
        await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner??''])
        if(url.pathname.startsWith('/rest/v1/rpc/')) {
          const fn=url.pathname.split('/').at(-1), body=JSON.parse(init.body??'{}'), keys=Object.keys(body)
          if(!/^home3d_ai_[a-z]+$/.test(fn)||keys.some(k=>!/^p_[a-z_]+$/.test(k)))throw new Error('Unexpected RPC')
          const result=(await db.query(`select public.${fn}(${keys.map((k,i)=>`${k}=>$${i+1}`).join(',')}) as result`,keys.map(k=>body[k]))).rows[0].result
          if(loseSubmit&&fn==='home3d_ai_submit')return response({code:'unknown',message:'Lost submit response'},500)
          return response(result)
        }
        if(url.pathname==='/rest/v1/home3d_ai_jobs') {
          const values=[],where=[]
          for(const [key,expression] of url.searchParams) {
            if(!['id','owner_id','kind','status','expires_at'].includes(key))continue
            const at=expression.indexOf('.'),op=expression.slice(0,at),value=expression.slice(at+1)
            values.push(op==='in'?value.slice(1,-1).split(','):value)
            where.push(op==='in'?`${key}=any($${values.length})`:`${key}${op==='lt'?'<':'='}$${values.length}`)
          }
          const statement=method==='DELETE'?'delete from public.home3d_ai_jobs':'select * from public.home3d_ai_jobs'
          const result=await db.query(`${statement}${where.length?' where '+where.join(' and '):''}${method==='GET'?' order by created_at limit 20':''}`,values)
          return response(result.rows)
        }
        if(url.pathname.startsWith('/storage/v1/object/')) {
          let path=decodeURIComponent(url.pathname.slice('/storage/v1/object/'.length)).replace(/^authenticated\//,'')
          const slash=path.indexOf('/'),bucket=slash<0?path:path.slice(0,slash),name=path.slice(slash+1)
          if(method==='DELETE') {
            const body=JSON.parse(init.body),removed=[]
            for(const name of body.prefixes){
              const result=await db.query('delete from storage.objects where bucket_id=$1 and name=$2 returning name',[bucket,name])
              if(result.rows.length){files.delete(name);removed.push({name})}
            }
            return response(removed)
          }
          if(method==='POST') {
            const type=headers.get('content-type')??'application/json'
            const blob=new Blob([init.body],{type})
            if(blob.size>Number(uploadBucket?.file_size_limit??33554432))return response({code:'too_big',message:'Too big'},413)
            if(uploadBucket?.allowed_mime_types && !uploadBucket.allowed_mime_types.includes(type))return response({code:'invalid_mime',message:'Unsupported file type'},415)
            await db.query('insert into storage.objects(bucket_id,name,metadata) values($1,$2,$3)',[bucket,name,JSON.stringify({size:blob.size,mimetype:type})])
            files.set(name,blob); return response({Key:path,Id:name})
          }
          const rows=(await db.query('select name from storage.objects where bucket_id=$1 and name=$2',[bucket,name])).rows
          if(!rows.length||!files.has(name))return response({code:'not_found',message:'Not found'},404)
          return new Response(files.get(name))
        }
        throw new Error('Unexpected route')
      } catch(error){return response({code:error.code??'error',message:error.message},error.code==='42501'?403:400)}
    })
  }
  return {...auth,fetch,files,db,serialized,loseSubmit(value){loseSubmit=value},async sql(statement,values=[]){return serialized(async()=>{await db.exec('reset role');return db.query(statement,values)})},async close(){await queue;await db.close()}}
}
