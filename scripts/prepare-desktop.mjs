import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url))
process.chdir(repo)
const target = join(repo, '.local', 'desktop-app')
// Only this generated staging directory is replaced; personal .local data stays outside.
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
writeFileSync(`${target}/package.json`, JSON.stringify({ name: pkg.name, productName: 'OpenHome3D',
  version: pkg.version, type: 'module', main: 'desktop/main.mjs', description: pkg.description,
  author: 'OpenHome3D contributors', license: pkg.license }, null, 2))
cpSync('dist-desktop', `${target}/dist`, { recursive: true })
for (const file of ['main.mjs', 'server.mjs', 'auth.mjs', 'cloud-auth.mjs']) {
  mkdirSync(`${target}/desktop`, { recursive: true })
  cpSync(`desktop/${file}`, `${target}/desktop/${file}`)
}
cpSync('.local/cloud-auth/cloud-auth-sdk.mjs', `${target}/desktop/cloud-auth-sdk.mjs`)
mkdirSync(`${target}/scripts`, { recursive: true })
for (const file of ['ai-api.mjs', 'ai-config.mjs', 'codex-command.mjs', 'deepseek.mjs', 'wan.mjs', 'plan-schema.mjs', 'plan-opening-evidence.mjs']) {
  cpSync(`scripts/${file}`, `${target}/scripts/${file}`)
}
for (const file of ['LICENSE', 'docs/windows-desktop.md']) cpSync(file, `${target}/${file.split('/').at(-1)}`)
console.log('Desktop staging ready: built UI, public models, local API; no personal configuration or project data.')
