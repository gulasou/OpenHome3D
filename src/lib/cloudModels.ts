import type { SupabaseClient } from '@supabase/supabase-js'
import { validUploadWallMount, type ModelDef } from '../models/registry'

export const CLOUD_MODEL_LIMIT = 50 * 1024 * 1024
export const CLOUD_MODEL_PAGE_SIZE = 12
const BUCKET = 'home3d-models'
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const TYPES = ['BEDS', 'SEATING', 'LIGHTING', 'TABLES', 'STORAGE', 'KITCHEN', 'BATHROOM', 'DECOR', 'OTHER']
export interface CloudModel {
  id: string; owner_id: string; name: string; category: string; thumbnail: string
  object_path: string; byte_size: number; created_at: string
  review_status: import('./operations').ModelState; review_revision: number; review_reason: string
}
export class CloudModelError extends Error {
  constructor(message: string, public status = 400, public code = 'error') { super(message); this.name = 'CloudModelError' }
}
function requireValue(valid: unknown, message = '云端模型数据无效'): asserts valid {
  if (!valid) throw new CloudModelError(message)
}
function check(error: { code?: string; message?: string } | null) {
  if (!error) return
  const setup = ['PGRST202', 'PGRST205', '42P01'].includes(error.code ?? '') || error.message === 'Bucket not found'
  throw new CloudModelError(setup ? '云端模型库尚未配置，请管理员执行 docs/cloud-models.sql' : '云端模型操作失败，请检查网络或权限后重试', 503)
}
function modelDef(value: unknown): ModelDef {
  const def = value as ModelDef
  const dimension = (v: number) => Number.isFinite(v) && v > 0 && v <= 100
  requireValue(def && typeof def.name === 'string' && def.name.trim().length > 0 && def.name.length <= 100
    && def.kind === 'upload' && TYPES.includes(def.type) && def.brand === 'MY UPLOADS'
    && Array.isArray(def.footprint) && def.footprint.length === 2 && def.footprint.every(dimension)
    && typeof def.height === 'number' && dimension(def.height)
    && (def.wallMountConfig === undefined || validUploadWallMount(def.wallMountConfig)))
  return { id: def.id, name: def.name.trim(), type: def.type, kind: 'upload', brand: 'MY UPLOADS',
    footprint: [...def.footprint], height: def.height, wallMountConfig: def.wallMountConfig ?? null }
}
/** Accept only embedded GLB assets so loading another user's model cannot fetch external files. */
export function validateCloudGlb(bytes: Uint8Array) {
  requireValue(bytes.byteLength >= 20, '模型文件不完整')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  requireValue(view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2 && view.getUint32(8, true) === bytes.length, '仅支持完整 GLB 2.0 模型')
  let offset = 12, document
  while (offset < bytes.length) {
    requireValue(offset + 8 <= bytes.length)
    const length = view.getUint32(offset, true), kind = view.getUint32(offset + 4, true)
    requireValue(length % 4 === 0 && offset + 8 + length <= bytes.length)
    if (offset === 12) {
      requireValue(kind === 0x4e4f534a)
      document = JSON.parse(new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + length)))
    }
    offset += 8 + length
  }
  requireValue(document?.asset?.version === '2.0' && Array.isArray(document.scenes), '模型缺少场景')
  for (const item of [...(document.buffers ?? []), ...(document.images ?? [])]) {
    requireValue(item && item.uri === undefined, '云端模型必须内嵌贴图和缓冲数据，请重新导出 GLB')
  }
}
export function parseCloudModel(json: string) {
  requireValue(typeof json === 'string' && new Blob([json]).size <= CLOUD_MODEL_LIMIT, '模型包超过 50 MB')
  const value = JSON.parse(json)
  requireValue(value?.format === 'home3d-model' && value.version === 1)
  const def = modelDef(value.def)
  requireValue(typeof value.data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value.data))
  const bytes = Uint8Array.from(atob(value.data), c => c.charCodeAt(0))
  validateCloudGlb(bytes)
  return { def, blob: new Blob([bytes], { type: 'model/gltf-binary' }) }
}
const thumbnailValid = (value: unknown): value is string => typeof value === 'string' && value.length <= 120_000
  && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
function row(value: unknown): CloudModel {
  const m = value as CloudModel
  requireValue(m && UUID.test(m.id) && UUID.test(m.owner_id) && typeof m.name === 'string' && m.name.length <= 100
    && TYPES.includes(m.category) && thumbnailValid(m.thumbnail) && m.object_path === `${m.owner_id}/${m.id}.json`
    && Number.isSafeInteger(m.byte_size) && m.byte_size > 0 && m.byte_size <= CLOUD_MODEL_LIMIT)
  return m
}
export function createCloudModels(client: SupabaseClient) {
  const user = async (expected: string) => {
    const { data, error } = await client.auth.getUser()
    if (error) throw new CloudModelError('暂时无法核验账号，请重新登录或检查网络', 401, 'auth')
    requireValue(UUID.test(expected) && data.user?.id === expected && data.user.email_confirmed_at, '请先登录并验证邮箱，账号变化后请重新打开模型库')
  }
  const get = async (id: string) => {
    requireValue(UUID.test(id))
    const result = await client.from('home3d_models').select('*').eq('id', id).maybeSingle()
    check(result.error); requireValue(result.data, '模型已被删除，请刷新列表')
    return row(result.data)
  }
  return {
    async list({ userId, page = 0, search = '', category = '' }: { userId: string; page?: number; search?: string; category?: string }) {
      await user(userId)
      requireValue(Number.isSafeInteger(page) && page >= 0 && page < 100_000 && typeof search === 'string' && search.length <= 100)
      requireValue(category === '' || TYPES.includes(category), '云端模型分类无效')
      let query = client.from('home3d_models').select('*').order('created_at', { ascending: false }).order('id')
        .or('review_status.eq.published,owner_id.eq.' + userId)
      if (category) query = query.eq('category', category)
      if (search.trim()) query = query.ilike('name', `%${search.trim().replace(/[%_\\]/g, '\\$&')}%`)
      const result = await query.range(page * CLOUD_MODEL_PAGE_SIZE, (page + 1) * CLOUD_MODEL_PAGE_SIZE - 1)
      check(result.error); await user(userId)
      return (result.data ?? []).map(row)
    },
    async publish({ userId, id, json, thumbnail }: { userId: string; id: string; json: string; thumbnail: string }) {
      await user(userId); requireValue(UUID.test(id) && thumbnailValid(thumbnail))
      const { def } = parseCloudModel(json), blob = new Blob([json], { type: 'application/json' })
      const path = `${userId}/${id}.json`
      const uploaded = await client.storage.from(BUCKET).upload(path, await blob.arrayBuffer(), { contentType: 'application/json', upsert: false })
      if (uploaded.error && String(uploaded.error.statusCode) === '409') {
        const existing = await client.storage.from(BUCKET).download(path)
        check(existing.error); requireValue(existing.data && await existing.data.text() === json, '上传记录已变化，请重新打开模型库后上传')
      } else check(uploaded.error)
      await user(userId)
      const result = await client.rpc('publish_home3d_model', { p_id: id, p_name: def.name, p_category: def.type, p_thumbnail: thumbnail, p_byte_size: blob.size })
      check(result.error)
      return row(result.data)
    },
    async download({ userId, id }: { userId: string; id: string }) {
      await user(userId)
      const model = await get(id), result = await client.storage.from(BUCKET).download(model.object_path)
      check(result.error); requireValue(result.data?.size === model.byte_size, '模型下载不完整')
      const json = await result.data.text(), asset = parseCloudModel(json)
      requireValue(asset.def.name === model.name && asset.def.type === model.category)
      await user(userId)
      return { model, json }
    },
    async remove({ userId, id }: { userId: string; id: string }) {
      await user(userId)
      const model = await get(id); requireValue(model.owner_id === userId, '只能删除自己上传的模型')
      const result = await client.rpc('delete_home3d_model', { p_id: id })
      check(result.error)
      const cleanup = await client.storage.from(BUCKET).remove([model.object_path])
      return { cleanupPending: !!cleanup.error || !cleanup.data?.some(item => item.name === model.object_path) }
    },
  }
}
