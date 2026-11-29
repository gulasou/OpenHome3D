import { readFile } from 'node:fs/promises'
import { remoteAiService } from './remote-ai-service.mjs'

/** Exercise model permissions in PostgreSQL while reusing the existing account/storage wire fixture. */
export async function cloudModelService() {
  const service = await remoteAiService()
  const migration = await readFile(new URL('../../docs/cloud-models.sql', import.meta.url), 'utf8')
  const ops = await readFile(new URL('../../docs/operations.sql', import.meta.url), 'utf8')
  const textures = await readFile(new URL('../../docs/cloud-textures.sql', import.meta.url), 'utf8')
  await service.serialized(async () => {
    await service.db.exec('reset role')
    await service.db.exec(migration); await service.db.exec(migration)
    await service.db.exec("alter table auth.users add column email text, add column created_at timestamptz default now(), add column role text default 'authenticated'")
    await service.db.exec(`create function storage.allow_any_operation(names text[]) returns boolean language sql stable
      as $$select coalesce(current_setting('test.storage_operation',true)=any(names),false)$$`)
    await service.db.exec(ops); await service.db.exec(ops); await service.db.exec(migration)
    await service.db.exec(textures)
  })
  const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const table = ['/rest/v1/home3d_models','/rest/v1/home3d_textures'].includes(url.pathname) ? url.pathname.split('/').at(-1) : null
    if (!table && !/^\/rest\/v1\/rpc\/((publish|delete)_home3d_(model|texture)|home3d_(ops_review_texture|ops_[a-z]+|ticket_[a-z]+|versions))$/.test(url.pathname)) {
      const reply = await service.fetch(input, init)
      if (url.pathname.startsWith('/storage/') && reply.status === 400 && (await reply.clone().json()).code === '23505') {
        return response({ statusCode: '409', message: 'The resource already exists' }, 409)
      }
      return reply
    }
    return service.serialized(async () => {
      const owner = service.sessions.get(new Headers(init.headers).get('authorization')?.replace('Bearer ', ''))?.user.id
      try {
        await service.db.exec('reset role')
        if (owner) {
          const email = [...service.sessions.values()].find(s => s.user.id === owner).user.email
          await service.db.query('insert into auth.users(id,email_confirmed_at,email) values($1,now(),$2) on conflict(id) do update set email=excluded.email',[owner,email])
        }
        await service.db.exec(`set role ${owner ? 'authenticated' : 'anon'}`)
        await service.db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner ?? ''])
        if (url.pathname.includes('/rpc/')) {
          const fn = url.pathname.split('/').at(-1), body = JSON.parse(init.body), keys = Object.keys(body)
          if (keys.some(key => !/^p_[a-z_]+$/.test(key))) throw new Error('Unexpected argument')
          const call = `public.${fn}(${keys.map((key,i)=>`${key}=>$${i+1}`).join(',')})`
          const many = ['home3d_versions','home3d_ticket_list','home3d_ticket_read'].includes(fn)
          const rows = (await service.db.query(many ? 'select * from '+call : 'select '+call+' as result', keys.map(key=>body[key]))).rows
          return response(many ? rows : rows[0].result)
        }
        const values = [], conditions = []
        const filterKeys = table === 'home3d_textures' ? ['id','name','surface','owner_id','review_status'] : ['id','name','category']
        for (const key of filterKeys) {
          const expression = url.searchParams.get(key)
          if (expression) {
            const at = expression.indexOf('.'), op = expression.slice(0, at)
            if (!['eq', 'ilike'].includes(op)) throw new Error('Unexpected filter')
            values.push(expression.slice(at + 1)); conditions.push(`${key} ${op === 'eq' ? '=' : 'ilike'} $${values.length}`)
          }
        }
        const offset = Number(url.searchParams.get('offset') ?? 0), limit = Number(url.searchParams.get('limit') ?? 12)
        values.push(limit, offset)
        const result = await service.db.query(`select to_jsonb(item) as row from public.${table} item ${conditions.length ? 'where ' + conditions.join(' and ') : ''} order by created_at desc,id limit $${values.length - 1} offset $${values.length}`, values)
        return response(result.rows.map(item => item.row))
      } catch (error) { return response({ code: error.code ?? 'error', message: error.message }, error.code === '42501' ? 403 : 400) }
    })
  }
  return { ...service, fetch }
}
