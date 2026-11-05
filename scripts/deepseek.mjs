import { DEEPSEEK_PLAN_SCHEMA, UNDERSTAND_PROMPT, DETAIL_TRACE_PROMPT } from './plan-schema.mjs'
import { measuredOpenings } from './plan-opening-evidence.mjs'

/** JSON mode guarantees JSON syntax; the application's wire schema still needs checking. */
function matchesSchema(value, schema) {
  if (schema.enum && !schema.enum.includes(value)) return false
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  if (!types.some(type => type === 'null' ? value === null
    : type === 'array' ? Array.isArray(value)
    : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
    : type === 'integer' ? Number.isInteger(value)
    : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
    : typeof value === type)) return false
  if (value === null) return true
  if (Array.isArray(value)) return value.length >= (schema.minItems ?? 0)
    && value.length <= (schema.maxItems ?? Infinity) && value.every(item => matchesSchema(item, schema.items))
  if (typeof value === 'object') return (schema.required ?? []).every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => schema.properties[key] && matchesSchema(value[key], schema.properties[key]))
  return true
}

export async function recognizeDeepSeek(image, { apiKey, model }, signal, { details = [], notes = '', imageSize } = {}) {
  let response
  try {
    response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model, stream: false, max_tokens: 64000,
        thinking: { type: 'enabled' }, reasoning_effort: 'low',
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: `${UNDERSTAND_PROMPT}\n${DETAIL_TRACE_PROMPT}\nKeep warnings brief; preserve all visible architecture and required fields. Match this schema exactly:\n${JSON.stringify(DEEPSEEK_PLAN_SCHEMA)}` },
          { role: 'user', content: [
            { type: 'text', text: 'Recognize this floor plan and return the complete JSON object.' + (imageSize ? ` FULL IMAGE width=${imageSize[0]}, height=${imageSize[1]} pixels. source.width/height must match these exactly; all crop coordinates refer to this image.` : '') },
            { type: 'image_url', image_url: { url: image, detail: 'original' } },
            ...details.flatMap((crop, i) => [
              { type: 'text', text: `Detail crop ${i + 1}: full-image [left,top,width,height]=${JSON.stringify(crop.rect)}. Do not change the full-image coordinate system.` },
              { type: 'image_url', image_url: { url: crop.image, detail: 'original' } },
            ]),
            ...(notes ? [{ type: 'text', text: `User architectural clarification: ${notes}` }] : []),
          ] },
        ],
      }),
    })
  } catch (error) {
    if (signal.aborted) throw error
    throw new Error('无法连接 DeepSeek，请检查网络后重试')
  }
  if (!response.ok) {
    // Never relay upstream messages, which may contain credentials or the uploaded drawing.
    const message = { 401: 'API Key 无效，请检查 .env.local 后重启服务', 403: '当前 API Key 没有访问权限',
      402: '账户余额不足', 429: '请求过于频繁，请稍后重试', 400: '模型或图片不受支持，请检查 DEEPSEEK_MODEL 是否支持图片输入' }[response.status]
    throw Object.assign(new Error(`DeepSeek：${message ?? `服务返回错误（HTTP ${response.status}），请稍后重试`}`), {
      code: [401, 403].includes(response.status) ? 'auth' : 'error',
    })
  }
  let result
  try { result = await response.json() } catch { throw new Error('DeepSeek 返回了无法读取的响应，请重试') }
  const choice = result?.choices?.[0]
  if (choice?.finish_reason === 'length') throw new Error('DeepSeek 输出达到长度上限，户型数据不完整，请缩小图片范围后重试')
  let plan
  try { plan = JSON.parse(choice?.message?.content) } catch { throw new Error('DeepSeek 未返回有效的户型 JSON，请重试') }
  if (!matchesSchema(plan, DEEPSEEK_PLAN_SCHEMA) || !plan.spaces.length || !plan.levels.length
    || plan.source.width <= 0 || plan.source.height <= 0 || plan.source.scale <= 0) {
    throw new Error('DeepSeek 返回的户型数据格式不完整，请重新识别')
  }
  if (imageSize && (plan.source.width !== imageSize[0] || plan.source.height !== imageSize[1])) {
    throw new Error('DeepSeek 返回的坐标基准与原图尺寸不一致，请重新识别')
  }
  return measuredOpenings(plan)
}
