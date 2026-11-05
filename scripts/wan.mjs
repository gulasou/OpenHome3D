import { setTimeout as delay } from 'node:timers/promises'

export const WAN_MODEL = 'wan2.7-image-pro'
const ENDPOINT = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const MAX_RESULT = 32 * 1024 * 1024

/** OSS result buckets and endpoint styles vary; keep downloads on public OSS over HTTPS. */
export function wanImageUrl(image) {
  let url
  try { url = new URL(image) } catch { throw new Error('百炼未返回可读取的图片') }
  const bucket = '[a-z0-9][a-z0-9-]{1,61}[a-z0-9]'
  const oss = new RegExp(`^${bucket}\\.(?:oss(?:-[a-z0-9-]+)?|[a-z0-9-]+\\.oss)\\.aliyuncs\\.com$`)
  if (!['http:', 'https:'].includes(url.protocol) || !oss.test(url.hostname)
    || url.hostname.split('.').slice(1).some(label => label.split('-').includes('internal'))
    || url.username || url.password || url.port) {
    throw new Error(`百炼返回了不受支持的图片域名（${url.hostname}），请核对结果地址；没有重新生成图片`)
  }
  // OSS signatures do not require plain HTTP. Preserve the path and signed query unchanged.
  url.protocol = 'https:'
  return url.href
}

async function wanRequest(url, options) {
  let response, result
  try { response = await fetch(url, options); result = await response.json() } catch (error) {
    if (options.signal.aborted) throw error
    throw new Error('无法读取百炼响应，请检查网络后重试')
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('百炼返回了无效响应，请稍后重试')
  if (!response.ok || result.code || result.status_code && result.status_code !== 200) {
    const status = response.ok ? result.status_code : response.status
    const message = { 400: '图片或提示词不符合要求，或模型尚未开通', 401: 'API Key 无效，请确认使用北京地域密钥',
      403: '当前账户没有模型权限，请检查模型开通及北京地域', 402: '账户余额不足', 429: '请求过于频繁，请稍后重试' }[status]
    throw Object.assign(new Error(`百炼：${message ?? '生成失败，请检查账户额度、内容限制或稍后重试'}`), {
      code: [401, 403].includes(status) ? 'auth' : 'error',
    })
  }
  return result
}

export function wanResultImage(result) {
  const output = result?.output
  const choices = Array.isArray(output?.choices) ? output.choices : []
  const image = choices.flatMap(choice => Array.isArray(choice?.message?.content) ? choice.message.content : [])
    .find(part => typeof part?.image === 'string')?.image
  const legacy = Array.isArray(output?.results) ? output.results.find(part => typeof part?.url === 'string')?.url : null
  return image || legacy || null
}

export async function renderWan(images, prompt, apiKey, signal, saveResult = () => {}) {
  // Wan follows the LAST image's ratio; keep the scene last and references first.
  const instruction = 'Edit the LAST image, which is the 3D scene. All earlier images are furniture material references only; do not copy their layouts or change the scene framing. Generate exactly one image.\n' + prompt
  if (instruction.length > 5000) throw new Error('百炼提示词过长，请将提示词和预设合计缩短到 4800 字符以内')
  if (images.length > 9 || images.some(image => Buffer.byteLength(image.split(',')[1] ?? '', 'base64') > 20 * 1024 * 1024)) {
    throw new Error('百炼最多支持 9 张输入图，每张须小于等于 20 MB')
  }
  const result = await wanRequest(ENDPOINT, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: WAN_MODEL,
        input: { messages: [{ role: 'user', content: [
          ...[...images.slice(1), images[0]].map(image => ({ image })), { text: instruction },
        ] }] },
        parameters: { size: '2K', n: 1, watermark: false },
      }),
    })
  return downloadWanResult(result, apiKey, signal, saveResult)
}

/** Both synchronous responses and task-query JSON contain the final image under output. */
export async function downloadWanResult(result, apiKey, signal, saveResult = () => {}) {
  await saveResult(result)
  const taskId = result.output?.task_id
  if (!wanResultImage(result) && taskId) {
    if (typeof taskId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(taskId)) throw new Error('百炼任务 ID 无效')
    while (!wanResultImage(result)) {
      signal.throwIfAborted()
      const status = result.output?.task_status
      if (['FAILED', 'CANCELED', 'UNKNOWN'].includes(status)) throw new Error('百炼任务失败、已取消或已过期；没有重新生成')
      if (status === 'SUCCEEDED') throw new Error('百炼任务已完成，但查询结果中没有图片链接')
      result = await wanRequest(`https://dashscope.aliyuncs.com/api/v1/tasks/${taskId}`, {
        method: 'GET', signal, headers: { Authorization: `Bearer ${apiKey}` },
      })
      if (result.output?.task_id && result.output.task_id !== taskId) throw new Error('百炼查询返回了不匹配的任务 ID')
      if (!wanResultImage(result) && !['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED', 'UNKNOWN'].includes(result.output?.task_status)) throw new Error('百炼任务查询响应不完整')
      if (wanResultImage(result) || ['SUCCEEDED', 'FAILED', 'CANCELED', 'UNKNOWN'].includes(result.output?.task_status)) await saveResult(result)
      if (!wanResultImage(result) && ['PENDING', 'RUNNING'].includes(result.output?.task_status)) await delay(2000, undefined, { signal })
    }
  }
  const url = wanImageUrl(wanResultImage(result))
  try {
    // Signed image URLs need no API key. Do not forward credentials or follow redirects.
    const download = await fetch(url, { signal, redirect: 'error' })
    if (!download.ok || Number(download.headers.get('content-length')) > MAX_RESULT || !download.body) {
      await download.body?.cancel().catch(() => {})
      throw new Error('download failed')
    }
    const reader = download.body.getReader(), chunks = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > MAX_RESULT) throw new Error('image too large')
        chunks.push(value)
      }
    } finally { await reader.cancel().catch(() => {}) }
    const buffer = Buffer.concat(chunks)
    if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_MAGIC)) throw new Error('not a PNG')
    const width = buffer.readUInt32BE(16), height = buffer.readUInt32BE(20)
    if (!width || !height || width > 8000 || height > 8000 || width * height > 16_777_216) throw new Error('invalid dimensions')
    return `data:image/png;base64,${buffer.toString('base64')}`
  } catch (error) {
    if (signal.aborted) throw error
    throw new Error('百炼已返回结果，但图片下载或校验失败，请检查网络；没有自动重新生成')
  }
}
