import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { pickPort } from './scripts/pick-port.mjs'
import { aiApi } from './scripts/ai-api.mjs'
import { validateCloudConfig } from './src/lib/accountConfig'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const port = pickPort()
  const env = loadEnv(mode, process.cwd(), '')
  const accountConfig = { url: env.VITE_SUPABASE_URL?.trim() ?? '', key: env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '' }
  if (accountConfig.url || accountConfig.key) validateCloudConfig(accountConfig)
  if (env.VITE_REMOTE_AI === 'true' && !accountConfig.url) throw new Error('远程 AI 客户端必须配置 Supabase 在线账号')
  return {
    build: { rollupOptions: { input: mode === 'desktop' ? 'index.html' : ['index.html','ops.html'] } },
    plugins: [react(), ...(mode === 'desktop' ? [{ name: 'desktop-account-config', generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'account-config.json', source: JSON.stringify(accountConfig) })
    } } satisfies Plugin] : []), aiApi({ deepseekApiKey: env.DEEPSEEK_API_KEY, deepseekModel: env.DEEPSEEK_MODEL, wanApiKey: env.DASHSCOPE_API_KEY })],
    server: { host: '127.0.0.1', port, strictPort: true,
      watch: { ignored: ['**/.local/**', '**/release/**', '**/dist-desktop/**'] },
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/**'] } },
  }
})
