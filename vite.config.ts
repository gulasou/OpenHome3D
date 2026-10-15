import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { pickPort } from './scripts/pick-port.mjs'
import { aiApi } from './scripts/ai-api.mjs'
import { mobileConfig } from './scripts/mobile.mjs'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const port = pickPort()
  const mobile = command === 'serve' && mode === 'mobile' ? mobileConfig(process.cwd(), port) : null
  return {
    cacheDir: mobile ? 'node_modules/.vite-mobile' : undefined,
    plugins: [react(), ...(mobile ? [mobile.plugin] : []), aiApi()],
    server: { host: '127.0.0.1', port, strictPort: true, ...mobile?.server },
  }
})
