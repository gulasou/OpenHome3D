import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { pickPort } from './scripts/pick-port.mjs'
import { aiApi } from './scripts/ai-api.mjs'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const port = pickPort()
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), aiApi({ deepseekApiKey: env.DEEPSEEK_API_KEY, deepseekModel: env.DEEPSEEK_MODEL, wanApiKey: env.DASHSCOPE_API_KEY })],
    server: { host: '127.0.0.1', port, strictPort: true,
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/wan-results/**'] } },
  }
})
