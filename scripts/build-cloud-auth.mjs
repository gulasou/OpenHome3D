import { build } from 'vite'

// Bundle the official SDK into the desktop resources; users need no Node installation.
await build({ configFile: false, ssr: { noExternal: true }, build: {
  ssr: 'src/lib/cloudAuth.ts', outDir: '.local/cloud-auth', target: 'node20',
  rollupOptions: { output: { entryFileNames: 'cloud-auth-sdk.mjs' } },
} })
