import { accountService } from './account-service.mjs'

/** SDK wire fixture, complemented by actual PostgreSQL/RLS tests in test-cloud-project-sql. */
export function cloudProjectService() {
  const service = accountService({ codeLength: 8 })
  const projects = new Map(), files = new Map(), calls = []
  let failPublish = false, losePublishResponse = false, failUpload = false, failCleanup = false
  const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  const error = (code, status = 400) => response({ code, message: 'mock cloud error' }, status)
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input)), method = init.method ?? 'GET'
    if (!url.pathname.startsWith('/rest/v1/') && !url.pathname.startsWith('/storage/v1/')) return service.fetch(input, init)
    const owner = service.sessions.get(new Headers(init.headers).get('authorization')?.replace('Bearer ', ''))?.user.id
    calls.push({ path: url.pathname, method, owner })
    if (!owner) return error('42501', 403)
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : {}
    if (url.pathname === '/rest/v1/home3d_projects') {
      let rows = [...projects.values()].filter(p => p.owner_id === owner)
      const ownerFilter = url.searchParams.get('owner_id')?.replace('eq.', '')
      if (ownerFilter) rows = rows.filter(p => p.owner_id === ownerFilter)
      const id = url.searchParams.get('id')?.replace('eq.', '')
      if (id) rows = rows.filter(p => p.id === id)
      rows.sort((a,b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id))
      const offset = Number(url.searchParams.get('offset') ?? 0), limit = Number(url.searchParams.get('limit') ?? 1000)
      return response(rows.slice(offset, offset + limit))
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const operation = url.pathname.split('/').at(-1)
      const current = projects.get(body.p_id)
      if (operation !== 'publish_home3d_project' || body.p_expected_revision !== null) {
        if (!current || current.owner_id !== owner || current.revision !== body.p_expected_revision) return error('40001')
      } else if (current) return error('40001')
      if (operation === 'delete_home3d_project') { projects.delete(current.id); return response({ previous_path: current.object_path }) }
      if (operation === 'rename_home3d_project') {
        const updated = { ...current, title: body.p_title, revision: current.revision + 1, updated_at: new Date().toISOString() }
        projects.set(updated.id, updated); return response(updated)
      }
      if (failPublish) return error('42501', 403)
      const file = files.get(body.p_object_path)
      if (!file || file.size !== body.p_byte_size || !body.p_object_path.startsWith(`${owner}/${body.p_id}/`)) return error('22023')
      const saved = { id: body.p_id, owner_id: owner, title: body.p_title, object_path: body.p_object_path,
        byte_size: body.p_byte_size, revision: (current?.revision ?? 0) + 1, updated_at: new Date().toISOString() }
      projects.set(saved.id, saved)
      if (losePublishResponse) return error('unknown', 503)
      return response({ project: saved, previous_path: current?.object_path })
    }
    if (url.pathname.startsWith('/storage/v1/object/')) {
      let path = decodeURIComponent(url.pathname.slice('/storage/v1/object/'.length))
      if (path.startsWith('authenticated/')) path = path.slice('authenticated/'.length)
      if (method === 'DELETE') {
        if (failCleanup) return error('42501', 403)
        const removed = []
        for (const name of body.prefixes ?? []) if (name.startsWith(`${owner}/`) && ![...projects.values()].some(p => p.object_path === name)) {
          files.delete(name); removed.push({ name })
        }
        return response(removed)
      }
      const name = path.slice('home3d-projects/'.length)
      if (!name.startsWith(`${owner}/`)) return error('42501', 403)
      if (method === 'POST') {
        if (failUpload) return error('quota_exceeded', 413)
        if (files.has(name)) return error('duplicate', 409)
        const blob = init.body instanceof FormData ? [...init.body.values()].find(value => value instanceof Blob) : new Blob([init.body], { type: 'application/json' })
        if (!(blob instanceof Blob)) throw new Error('Expected complete project Blob')
        files.set(name, blob); return response({ Key: path, Id: name })
      }
      if (method === 'GET') return files.has(name) ? new Response(files.get(name)) : error('not_found', 404)
    }
    throw new Error(`Unexpected cloud route: ${method} ${url.pathname}`)
  }
  return { ...service, fetch, projects, files, projectCalls: calls,
    failPublish(value) { failPublish = value }, losePublishResponse(value) { losePublishResponse = value },
    failUpload(value) { failUpload = value }, failCleanup(value) { failCleanup = value } }
}
