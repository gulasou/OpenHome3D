import type { SupabaseClient } from '@supabase/supabase-js'
import { modelStates, type ModelState } from './operations'
import { validTextureWidth, WALL_TEXTURE_LIMIT } from './wallTexture'

export type TextureSurface = 'wall' | 'floor' | 'ceiling'
export interface CloudTexture {
  id: string; owner_id: string; name: string; surface: TextureSurface; width_m: number
  thumbnail: string; object_path: string; byte_size: number; created_at: string
  review_status: ModelState; review_revision: number; review_reason: string
}
export const CLOUD_TEXTURE_PAGE_SIZE = 12
const bucket = 'home3d-textures', table = 'home3d_textures'
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const surfaces = ['wall', 'floor', 'ceiling']
const jpegPrefix = 'data:image/jpeg;base64,'
type Identity = {userId: string; id: string}
type ListInput = {userId: string; scope?: 'shared'|'mine'|'review'; page?: number; surface?: TextureSurface; state?: ModelState}
type PublishInput = Identity & {name: string; surface: TextureSurface; widthM: number; data: string; thumbnail: string}

class CloudTextureError extends Error {
  constructor(message: string, public status = 400) { super(message); this.name = 'CloudTextureError' }
}
function requireValue(value: unknown, message = '云端贴图数据无效'): asserts value {
  if (!value) throw new CloudTextureError(message)
}
function check(error: {code?: string; message?: string} | null) {
  if (!error) return
  if (['PGRST202', 'PGRST205', '42P01'].includes(error.code ?? '') || error.message === 'Bucket not found')
    throw new CloudTextureError('云端贴图库尚未配置，请管理员执行 docs/cloud-textures.sql', 503)
  if (error.code === '42501') throw new CloudTextureError('当前账号无权执行此操作', 403)
  if (error.code === 'P0001' && error.message) throw new CloudTextureError(error.message, 409)
  throw new CloudTextureError('云端贴图操作失败，请检查网络或刷新后重试', 503)
}
function dataBytes(data: string): Uint8Array<ArrayBuffer> {
  const payload = data.slice(data.indexOf(',') + 1)
  requireValue(payload.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload), '图片编码无效')
  return Uint8Array.from(atob(payload), c => c.charCodeAt(0))
}
// The browser decodes the pixels on use. Bound the declared dimensions before sending any image to it.
function checkJpeg(bytes: Uint8Array) {
  requireValue(bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217, 'JPEG 图片无效或不完整')
  for (let p = 2; p + 3 < bytes.length;) {
    requireValue(bytes[p++] === 255)
    while (bytes[p] === 255) p++
    const marker = bytes[p++], size = bytes[p] * 256 + bytes[p + 1]
    requireValue(size >= 2 && p + size <= bytes.length && marker !== 218 && marker !== 217)
    if ([192, 193, 194].includes(marker)) {
      const h = bytes[p+3] * 256 + bytes[p+4], w = bytes[p+5] * 256 + bytes[p+6]
      requireValue(size >= 8 && w > 0 && h > 0 && Math.max(w,h) <= 2048, '贴图最长边不能超过 2048 像素')
      return
    }
    p += size
  }
  throw new CloudTextureError('无法读取 JPEG 尺寸')
}
function checkThumbnail(data: string) {
  requireValue(typeof data === 'string' && data.length <= 120_000 && /^data:image\/(jpeg|png);base64,/.test(data), '缩略图无效')
  const bytes = dataBytes(data)
  if (data.startsWith(jpegPrefix)) return checkJpeg(bytes)
  const png = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]
  requireValue(bytes.length >= 33 && png.every((b,i) => bytes[i] === b), '缩略图无效')
  const view = new DataView(bytes.buffer), w = view.getUint32(16), h = view.getUint32(20)
  requireValue(w > 0 && h > 0 && Math.max(w,h) <= 2048, '缩略图尺寸无效')
}
function row(item: unknown): CloudTexture {
  const t = item as CloudTexture
  requireValue(t && uuid.test(t.id) && uuid.test(t.owner_id) && t.object_path === `${t.owner_id}/${t.id}.jpg`
    && typeof t.name === 'string' && t.name.trim() && t.name.length <= 100 && surfaces.includes(t.surface) && validTextureWidth(t.width_m)
    && Number.isSafeInteger(t.byte_size) && t.byte_size > 0 && t.byte_size <= WALL_TEXTURE_LIMIT
    && Object.hasOwn(modelStates,t.review_status) && Number.isSafeInteger(t.review_revision) && t.review_revision >= 0)
  // Keep a malformed preview from hiding every other item (and the review controls).
  try { checkThumbnail(t.thumbnail) } catch { return {...t,thumbnail:''} }
  return t
}
export function createCloudTextures(client: SupabaseClient) {
  const files = client.storage.from(bucket)
  async function user(id: string) {
    const {data,error} = await client.auth.getUser()
    if (error || !uuid.test(id) || data.user?.id !== id || !data.user.email_confirmed_at)
      throw new CloudTextureError('请先登录并验证邮箱，切换账号后请重新打开贴图库', 401)
  }
  async function get(id: string) {
    requireValue(uuid.test(id))
    const {data,error} = await client.from(table).select('*').eq('id',id).maybeSingle()
    check(error); requireValue(data, '贴图已下架或删除，请刷新列表')
    return row(data)
  }
  return {
    async list({userId,page = 0,scope = 'shared',surface,state}: ListInput) {
      await user(userId)
      requireValue(Number.isSafeInteger(page) && page >= 0 && page < 100_000 && ['shared','mine','review'].includes(scope)
        && (!surface || surfaces.includes(surface)) && (!state || Object.hasOwn(modelStates,state)))
      let q = client.from(table).select('*').order('created_at',{ascending:false}).order('id')
      if (scope === 'shared') q = q.eq('review_status','published')
      if (scope === 'mine') q = q.eq('owner_id',userId)
      if (scope === 'review' || (scope === 'mine' && state)) q = q.eq('review_status',state ?? 'pending')
      if (surface) q = q.eq('surface',surface)
      const {data,error} = await q.range(page*CLOUD_TEXTURE_PAGE_SIZE,(page+1)*CLOUD_TEXTURE_PAGE_SIZE-1)
      check(error); await user(userId)
      return (data ?? []).map(row)
    },
    async publish({userId,id,name,surface,widthM,data,thumbnail}: PublishInput) {
      await user(userId)
      requireValue(uuid.test(id) && typeof name === 'string' && name.trim() && name.trim().length <= 100 && surfaces.includes(surface) && validTextureWidth(widthM))
      requireValue(typeof data === 'string' && data.startsWith(jpegPrefix) && data.length <= jpegPrefix.length + Math.ceil(WALL_TEXTURE_LIMIT/3)*4, '请上传不超过 10 MB 的 JPEG 贴图')
      checkThumbnail(thumbnail)
      const bytes = dataBytes(data), path = `${userId}/${id}.jpg`
      requireValue(bytes.length <= WALL_TEXTURE_LIMIT); checkJpeg(bytes)
      const upload = await files.upload(path,bytes.buffer,{contentType:'image/jpeg',upsert:false})
      if (upload.error && (String(upload.error.statusCode) === '409' || upload.error.name === 'Duplicate' || upload.error.message === 'The resource already exists')) {
        const existing = await files.download(path)
        check(existing.error); requireValue(existing.data?.size === bytes.length, '同一提交的图片已变化')
        const saved = new Uint8Array(await existing.data.arrayBuffer())
        requireValue(bytes.every((b,i) => b === saved[i]), '同一提交的图片已变化')
      } else check(upload.error)
      await user(userId)
      const result = await client.rpc('publish_home3d_texture',{p_id:id,p_name:name.trim(),p_surface:surface,p_width_m:widthM,p_thumbnail:thumbnail,p_byte_size:bytes.length})
      if (result.error && !upload.error) await files.remove([path]).catch(() => {}) // Storage protects objects with a committed row.
      check(result.error)
      await user(userId)
      return row(result.data)
    },
    async download({userId,id}: Identity) {
      await user(userId)
      const texture = await get(id), result = await files.download(texture.object_path)
      check(result.error); requireValue(result.data?.size === texture.byte_size, '贴图下载不完整')
      const bytes = new Uint8Array(await result.data.arrayBuffer())
      checkJpeg(bytes)
      let raw = ''
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i,i+8192))
      await user(userId)
      return {texture,data:jpegPrefix + btoa(raw)}
    },
    async remove({userId,id}: Identity) {
      await user(userId); requireValue(uuid.test(id))
      const {data: deleted,error} = await client.rpc('delete_home3d_texture',{p_id:id})
      check(error)
      const path = `${userId}/${id}.jpg`, cleanup = await files.remove([path])
      return {cleanupPending: !!cleanup.error || (deleted === true && !cleanup.data?.some(item => item.name === path))}
    },
    async review({userId,id,revision,state,reason = ''}: Identity & {revision: number; state: ModelState; reason?: string}) {
      await user(userId)
      requireValue(uuid.test(id) && Number.isSafeInteger(revision) && revision >= 0 && Object.hasOwn(modelStates,state) && typeof reason === 'string')
      const result = await client.rpc('home3d_ops_review_texture',{p_id:id,p_revision:revision,p_state:state,p_reason:reason.trim()})
      check(result.error)
    },
  }
}
