import type { SupabaseClient } from '@supabase/supabase-js'

export const roles = { review: '素材审核', support: '客服工单', release: '版本发布', audit: '审计统计', admin: '管理员' } as const
export type Role = keyof typeof roles
export const modelStates = { pending: '待审核', published: '已上架', rejected: '已驳回', offline: '已下架' } as const
export type ModelState = keyof typeof modelStates
export const ticketStates = { open: '待处理', working: '处理中', closed: '已关闭' } as const
export interface Ticket {id: string; owner_id: string; title: string; state: keyof typeof ticketStates; assignee: string | null; updated_at: string}
export interface Message {id: string; author: string; staff: boolean; body: string; files: string[]; created_at: string}
export interface Release {id: string; version: string; platform: 'web'|'windows'; notes: string; url: string; withdrawn: boolean; created_at: string}
export interface ReviewedModel { id: string; name: string; thumbnail: string; category: string; byte_size: number; review_status: ModelState; review_reason: string; review_revision: number }
export interface Assignment { user_id: string; email: string; roles: Role[] }
export interface Audit {id: number; at: string; actor: string; email: string | null; action: string; target: string; detail: string}
export interface DailyActivity {day: string; accounts: number; models: number; tickets: number}
export interface Stats {daily?: DailyActivity[]; since: string; accounts: number; models: number; approved: number; rejected: number; offline: number; pending: number; open: number; tickets: number; closed: number; ai: Record<string,number>}
export function newerVersion(version: string, installed: string) {
  const valid = /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/
  if (!valid.test(version) || !valid.test(installed)) return false
  const current = installed.split('.').map(Number)
  for (const [i, part] of version.split('.').entries()) {
    if (+part !== current[i]) return +part > current[i]
  }
  return false
}
export function downloadUrl(url: string) {
  try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password ? u.href : undefined }
  catch { return undefined }
}
function check(error: {message: string; code?: string} | null) {
  if (!error) return
  if (error.code === 'PGRST202') throw new Error('运营服务尚未初始化，请管理员执行 operations.sql')
  if (error.code === '42501') throw new Error('当前账号无权执行此操作')
  if (error.code === 'P0002') throw new Error('没有找到对应的记录或已验证账号')
  if (error.code === '23505') throw new Error('该记录已存在，请刷新')
  if (error.code === '23514') throw new Error('字段格式或长度无效，请检查输入')
  throw new Error(error.message)
}
const bucket = 'home3d-feedback'
const maxImage = 5 * 1024 * 1024
function imageBytes(data: string) {
  const match = /^data:image\/(jpeg|png|webp);base64,/.exec(data)
  if (!match || data.length > 4*Math.ceil(maxImage/3)+32) throw new Error('请选择 5 MB 以内的 JPG、PNG 或 WebP 截图')
  const raw = atob(data.slice(match[0].length)), type = match[1]
  if (raw.length > maxImage || !(type==='jpeg' ? raw.startsWith('\xff\xd8\xff') : type==='png' ? raw.startsWith('\x89PNG\r\n\x1a\n') : raw.startsWith('RIFF') && raw.slice(8,12)==='WEBP')) throw new Error('截图内容或格式无效')
  return { type, bytes: Uint8Array.from(raw, c => c.charCodeAt(0)) }
}
export function createOperations(client: SupabaseClient) {
  async function rpc<T>(name: string, args: Record<string, unknown> = {}) {
    const {data,error} = await client.rpc(name,args); check(error); return data as T
  }
  return {
    roles: () => rpc<Role[]>('home3d_ops_roles'),
    list: <T>(view: string,page: number,filter: Record<string,string> = {}) => rpc<T[]>('home3d_ops_list',{p_view:view,p_page:page,p_filter:filter}),
    grant: (email: string,role: Role,enable: boolean) => rpc<void>('home3d_ops_grant',{p_email:email,p_role:role,p_enable:enable}),
    review: (id: string,revision: number,state: ModelState,reason: string) => rpc<void>('home3d_ops_review',{p_id:id,p_revision:revision,p_state:state,p_reason:reason}),
    stats: (days: number) => rpc<Stats>('home3d_ops_stats',{p_days:days}),
    release: (version: string,platform: string,notes: string,url: string) => rpc<string>('home3d_ops_release',{p_version:version,p_platform:platform,p_notes:notes,p_url:url}),
    withdraw: (id: string) => rpc<void>('home3d_ops_withdraw',{p_id:id}),
    assign: (id: string,action: 'claim'|'close') => rpc<void>('home3d_ops_ticket',{p_id:id,p_action:action}),
    tickets: ({staff=false,page=0}: {staff?: boolean;page?: number}) => rpc<Ticket[]>('home3d_ticket_list',{p_staff:staff,p_page:page}),
    messages: ({id,page=0}: {id: string;page?: number}) => rpc<Message[]>('home3d_ticket_read',{p_id:id,p_page:page}),
    versions: ({platform,page=0}: {platform: string;page?: number}) => rpc<Release[]>('home3d_versions',{p_platform:platform,p_page:page}),
    resubmit: ({id,revision}: {id: string;revision: number}) => rpc<void>('home3d_ops_review',{p_id:id,p_revision:revision,p_state:'pending',p_reason:''}),
    async message({ticket,id,title,body,images,user}: {ticket: string;id: string;title: string|null;body: string;images: string[];user: string}) {
      const account = await client.auth.getUser()
      if (!account.data.user?.email_confirmed_at || account.data.user.id!==user) throw new Error('请先登录并验证邮箱')
      if (!Array.isArray(images) || images.length>3) throw new Error('单条消息最多附 3 张截图')
      const files: string[] = []
      for (const [index,{type,bytes}] of images.map(imageBytes).entries()) {
        const path = user+'/'+id+'/'+index+'.'+type
        const result = await client.storage.from(bucket).upload(path,bytes,{contentType:'image/'+type,upsert:false})
        if (result.error && String(result.error.statusCode)==='409') {
          const old = await client.storage.from(bucket).download(path); check(old.error)
          const saved = new Uint8Array(await old.data!.arrayBuffer())
          if (saved.length!==bytes.length || !saved.every((v,i)=>v===bytes[i])) throw new Error('截图已变化，请重新选择')
        } else check(result.error)
        files.push(path)
      }
      await rpc('home3d_ticket_message',{p_ticket:ticket,p_id:id,p_title:title,p_body:body,p_files:files})
    },
    async picture({path}: {path: string}) {
      const result = await client.storage.from(bucket).download(path); check(result.error)
      const blob = result.data!
      if (blob.size>maxImage) throw new Error('截图超过大小限制')
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let raw = ''
      for (let i=0;i<bytes.length;i+=8192) raw += String.fromCharCode(...bytes.subarray(i,i+8192))
      const url = 'data:image/'+path.split('.').pop()+';base64,'+btoa(raw)
      imageBytes(url); return url
    },
  }
}

