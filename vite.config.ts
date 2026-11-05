import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { pickPort } from './scripts/pick-port.mjs'
import { aiApi } from './scripts/ai-api.mjs'
import { mobileConfig } from './scripts/mobile.mjs'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const port = pickPort()
  const env = loadEnv(mode, process.cwd(), '')
  const mobile = command === 'serve' && mode === 'mobile' ? mobileConfig(process.cwd(), port) : null
  return {
    cacheDir: mobile ? 'node_modules/.vite-mobile' : undefined,
    plugins: [react(), ...(mobile ? [mobile.plugin] : []), aiApi({ deepseekApiKey: env.DEEPSEEK_API_KEY, deepseekModel: env.DEEPSEEK_MODEL, wanApiKey: env.DASHSCOPE_API_KEY })],
    server: { host: '127.0.0.1', port, strictPort: true, ...mobile?.server,
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/wan-results/**'] } },
  }
})
