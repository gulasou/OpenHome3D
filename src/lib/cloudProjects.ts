import type { SupabaseClient } from '@supabase/supabase-js'

export const CLOUD_PROJECT_LIMIT = 50 * 1024 * 1024
export const CLOUD_PROJECT_PAGE_SIZE = 20
const BUCKET = 'home3d-projects'
const TABLE = 'home3d_projects'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export interface CloudProject {
  id: string; owner_id: string; title: string; object_path: string
  byte_size: number; revision: number; updated_at: string
}
export class CloudProjectError extends Error {
  constructor(message: string, public status = 400, public code = 'error') { super(message); this.name = 'CloudProjectError' }
}
function fail(error: unknown): never {
  const value = error as { code?: string; status?: number; statusCode?: string; message?: string }
  if (value instanceof CloudProjectError) throw value
  if (value.code === '40001') throw new CloudProjectError('此工程已被其他设备修改，请刷新列表后再保存，或另存为新工程', 409, 'conflict')
  if (['PGRST205', 'PGRST202', '42P01'].includes(value.code ?? '') || value.message === 'Bucket not found') {
    throw new CloudProjectError('云端工程尚未配置，请先在 Supabase 执行 docs/cloud-projects.sql', 503, 'setup-required')
  }
  if (value.code === 'P0002') throw new CloudProjectError('工程不存在或无权访问，请刷新列表', 404, 'not-found')
  if (value.code === '42501' || value.status === 403 || value.statusCode === '403') throw new CloudProjectError('无权访问此工程，或云端权限尚未正确配置', 403, 'forbidden')
  throw new CloudProjectError('云端工程操作失败，请检查网络、存储额度及配置后重试；本机工程仍保留', 503)
}
function idOf(value: string) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new CloudProjectError('工程标识无效')
  return value
}
function titleOf(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80) throw new CloudProjectError('工程名称需为 1–80 个字符')
  return value.trim()
}
function revisionOf(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw new CloudProjectError('工程版本无效，请刷新列表')
  return value
}
export function cloudProjectBlob(json: string) {
  if (typeof json !== 'string' || !json.length) throw new CloudProjectError('工程内容为空')
  const blob = new Blob([json], { type: 'application/json' })
  if (blob.size > CLOUD_PROJECT_LIMIT) throw new CloudProjectError('完整工程超过 50 MB 云端上传上限，请减小模型/贴图或使用本地保存', 413)
  let data
  try { data = JSON.parse(json) } catch { throw new CloudProjectError('工程内容不是完整 JSON') }
  if (data?.format !== 'home3d-cartoon' || data.version !== 1 || !data.scene || !Array.isArray(data.models) || !Array.isArray(data.photos)) throw new CloudProjectError('只支持完整 .home3d 工程')
  return blob
}

/** Metadata publication is atomic; Storage files are immutable and private. */
export function createCloudProjects(client: SupabaseClient) {
  const user = async (expected: string) => {
    idOf(expected)
    const { data, error } = await client.auth.getUser()
    if (error || !data.user?.email_confirmed_at) throw new CloudProjectError('请先登录在线邮箱账号', 401, 'unauthorized')
    if (data.user.id !== expected) throw new CloudProjectError('登录账号已变化，请关闭后重新打开云端工程', 401, 'account-changed')
    return expected
  }
  const row = (data: unknown, userId: string): CloudProject => {
    const p = data as CloudProject
    if (!p || !UUID.test(p.id) || p.owner_id !== userId || !p.object_path?.startsWith(`${userId}/${p.id}/`)
      || !new RegExp(`^${userId}/${p.id}/[0-9a-f-]{36}\\.home3d$`, 'i').test(p.object_path)
      || !Number.isSafeInteger(p.byte_size) || p.byte_size < 1 || p.byte_size > CLOUD_PROJECT_LIMIT
      || !Number.isSafeInteger(p.revision) || p.revision < 1 || typeof p.title !== 'string' || !Number.isFinite(Date.parse(p.updated_at))) throw new CloudProjectError('云端工程记录无效')
    return p
  }
  const get = async (userId: string, id: string) => {
    const result = await client.from(TABLE).select('*').eq('owner_id', userId).eq('id', idOf(id)).maybeSingle()
    if (result.error) fail(result.error)
    if (!result.data) throw new CloudProjectError('工程不存在或无权访问，请刷新列表', 404, 'not-found')
    return row(result.data, userId)
  }
  const cleanup = async (userId: string, path?: string) => {
    if (!path || !path.startsWith(`${userId}/`)) return false
    try {
      // SQL denies deleting any file still referenced by a current project, including a lost publish response.
      const result = await client.storage.from(BUCKET).remove([path])
      return !!result.error || !result.data?.some(object => object.name === path)
    } catch { return true }
  }
  return {
    async list({ userId, page = 0 }: { userId: string; page?: number }) {
      await user(userId)
      if (!Number.isSafeInteger(page) || page < 0 || page > 100_000) throw new CloudProjectError('页码无效')
      const result = await client.from(TABLE).select('*').eq('owner_id', userId).order('updated_at', { ascending: false }).order('id')
        .range(page * CLOUD_PROJECT_PAGE_SIZE, (page + 1) * CLOUD_PROJECT_PAGE_SIZE - 1)
      if (result.error) fail(result.error)
      await user(userId)
      return (result.data ?? []).map(p => row(p, userId))
    },
    async download({ userId, id }: { userId: string; id: string }) {
      await user(userId)
      const project = await get(userId, id)
      const result = await client.storage.from(BUCKET).download(project.object_path)
      if (result.error) fail(result.error)
      if (!result.data || result.data.size !== project.byte_size || result.data.size > CLOUD_PROJECT_LIMIT) throw new CloudProjectError('下载的工程不完整，请重试')
      const json = await result.data.text()
      cloudProjectBlob(json)
      await user(userId)
      return { project, json }
    },
    async save({ userId, title, json, id, revision }: { userId: string; title: string; json: string; id?: string; revision?: number }) {
      await user(userId)
      title = titleOf(title)
      const blob = cloudProjectBlob(json)
      const projectId = id ? idOf(id) : crypto.randomUUID()
      if (id) {
        revisionOf(revision!)
        const current = await get(userId, projectId)
        if (current.revision !== revision) throw new CloudProjectError('此工程已更新，请刷新列表或另存为新工程', 409, 'conflict')
      }
      const path = `${userId}/${projectId}/${crypto.randomUUID()}.home3d`
      const uploaded = await client.storage.from(BUCKET).upload(path, await blob.arrayBuffer(), { contentType: 'application/json', upsert: false })
      if (uploaded.error) fail(uploaded.error)
      try {
        await user(userId)
        const result = await client.rpc('publish_home3d_project', { p_id: projectId, p_title: title, p_object_path: path, p_byte_size: blob.size, p_expected_revision: id ? revision : null })
        if (result.error) fail(result.error)
        const project = row(result.data?.project, userId)
        const cleanupPending = await cleanup(userId, result.data.previous_path)
        return { project, cleanupPending }
      } catch (error) {
        // A timeout may hide a committed publish. Never delete its upload on an ambiguous failure.
        if (error instanceof CloudProjectError && ['conflict', 'not-found'].includes(error.code)) await cleanup(userId, path)
        throw error
      }
    },
    async rename({ userId, id, title, revision }: { userId: string; id: string; title: string; revision: number }) {
      await user(userId)
      const result = await client.rpc('rename_home3d_project', { p_id: idOf(id), p_title: titleOf(title), p_expected_revision: revisionOf(revision) })
      if (result.error) fail(result.error)
      return row(result.data, userId)
    },
    async remove({ userId, id, revision }: { userId: string; id: string; revision: number }) {
      await user(userId)
      const result = await client.rpc('delete_home3d_project', { p_id: idOf(id), p_expected_revision: revisionOf(revision) })
      if (result.error) fail(result.error)
      return { cleanupPending: await cleanup(userId, result.data?.previous_path) }
    },
  }
}
