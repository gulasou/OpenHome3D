import { get, set } from 'idb-keyval'
import { useStore } from '../state/store'
import { MODEL_BLOB_KEY } from '../three/runtime'
import { getThumbnail } from './thumbnails'
import { parseCloudModel, CLOUD_MODEL_LIMIT } from './cloudModels'

export async function packCloudModel(modelId: string) {
  const def = useStore.getState().uploads.find(model => model.id === modelId)
  if (!def) throw new Error('请先将模型添加到本机模型库')
  const blob = await get<Blob>(MODEL_BLOB_KEY(modelId))
  if (!(blob instanceof Blob) || blob.size > CLOUD_MODEL_LIMIT) throw new Error('模型文件缺失或过大，模型包上限为 50 MB')
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('读取模型失败'))
    reader.readAsDataURL(blob)
  })
  const json = JSON.stringify({ format: 'home3d-model', version: 1, def, data })
  parseCloudModel(json)
  const thumbnail = await getThumbnail(def)
  if (!thumbnail.startsWith('data:image/png;base64,')) throw new Error('模型缩略图生成失败，请检查模型后重试')
  return { json, thumbnail }
}

/** Keep the downloaded asset independent of later cloud removal or changes to other users' libraries. */
export async function installCloudModel(id: string, json: string) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error('模型标识无效')
  const localId = `upload:${id}`
  const existing = useStore.getState().uploads.find(model => model.id === localId)
  if (existing) return existing
  const { def, blob } = parseCloudModel(json), local = { ...def, id: localId }
  await set(MODEL_BLOB_KEY(localId), blob)
  useStore.getState().addUpload(local)
  return local
}
