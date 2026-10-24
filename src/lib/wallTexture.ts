import { get } from 'idb-keyval'

export interface WallTextureRef { key: string; widthM: number }
export interface WallTextureImage { data: string; image: HTMLImageElement }
export const WALL_TEXTURE_PREFIX = 'wall-texture:'
export const WALL_TEXTURE_LIMIT = 10 * 1024 * 1024
export const validTextureWidth = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= .1 && value <= 5
export function validWallTexture(value: unknown): value is WallTextureRef {
  const item = value as WallTextureRef | null
  return !!item && typeof item.key === 'string' && /^wall-texture:[a-zA-Z0-9-]+$/.test(item.key) && validTextureWidth(item.widthM)
}

function decodeImage(src: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = src
  return image.decode().then(() => image).catch(() => { throw new Error('无法读取图片，请使用有效的 JPG、PNG 或 WebP') })
}

/** Files and imported packages share one bounded, opaque JPEG representation. */
export async function prepareWallTexture(file: Blob): Promise<WallTextureImage> {
  if (!file.size || file.size > WALL_TEXTURE_LIMIT) throw new Error('图片须小于等于 10 MB')
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const jpeg = header[0] === 255 && header[1] === 216 && header[2] === 255
  const png = [137,80,78,71,13,10,26,10].every((v,i) => header[i] === v)
  const webp = String.fromCharCode(...header.slice(0,4)) === 'RIFF' && String.fromCharCode(...header.slice(8,12)) === 'WEBP'
  if (!jpeg && !png && !webp) throw new Error('仅支持 JPG、PNG 和 WebP 图片')
  const url = URL.createObjectURL(file)
  try {
    const source = await decodeImage(url)
    const ratio = Math.min(1, 2048 / Math.max(source.naturalWidth, source.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(source.naturalWidth * ratio)); canvas.height = Math.max(1, Math.round(source.naturalHeight * ratio))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法处理图片')
    context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    return readWallTextureImage(canvas.toDataURL('image/jpeg', .92))
  } finally { URL.revokeObjectURL(url) }
}

export async function readWallTextureImage(data: unknown): Promise<WallTextureImage> {
  if (typeof data !== 'string' || data.length > Math.ceil(WALL_TEXTURE_LIMIT / 3) * 4 + 32 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new Error('贴图数据无效：须为不超过 10 MB 的内嵌 JPEG')
  }
  const image = await decodeImage(data)
  if (!image.naturalWidth || !image.naturalHeight || Math.max(image.naturalWidth, image.naturalHeight) > 2048) throw new Error('贴图尺寸无效：最长边不能超过 2048 像素')
  return { data, image }
}

const images = new Map<string, Promise<WallTextureImage>>()
export const rememberWallTexture = (key: string, image: WallTextureImage) => images.set(key, Promise.resolve(image))
export const forgetWallTexture = (key: string) => images.delete(key)
export function loadWallTexture(key: string): Promise<WallTextureImage> {
  let loading = images.get(key)
  if (!loading) {
    loading = get(key).then(readWallTextureImage)
    images.set(key, loading)
    void loading.catch(() => { if (images.get(key) === loading) images.delete(key) })
  }
  return loading
}
