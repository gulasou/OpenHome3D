export interface CloudConfig { url: string; key: string }

/** Validate before Vite can embed a value into public assets. */
export function validateCloudConfig({ url, key }: CloudConfig) {
  try {
    const address = new URL(url)
    if (address.protocol !== 'https:' || address.username || address.password || address.search || address.hash || address.pathname !== '/') throw new Error()
    if (!key.startsWith('sb_publishable_')) {
      const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
      if (payload.role !== 'anon') throw new Error()
    }
  } catch { throw new Error('在线账号配置无效：请填写 HTTPS 项目地址和公开客户端 Key，不能使用管理员密钥') }
}
