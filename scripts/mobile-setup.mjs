import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lanAddresses } from './mobile.mjs'

const root = process.cwd()
const directory = join(root, '.local', 'mobile')
const addresses = lanAddresses()
const ip = process.argv[2] || (addresses.length === 1 ? addresses[0] : '')
if (!addresses.includes(ip)) {
  console.error(`请选择电脑的 Wi-Fi IPv4 地址：npm run mobile:setup -- <IP>\n候选地址：${addresses.join(', ')}\n详见 docs/mobile.md`)
  process.exit(1)
}
const bundled = join(root, '.local', 'tools', process.platform === 'win32' ? 'mkcert.exe' : 'mkcert')
const command = existsSync(bundled) ? bundled : 'mkcert'
function run(args) {
  const installing = args[0] === '-install'
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: !installing, stdio: installing ? 'inherit' : 'pipe' })
  if (result.error || result.status !== 0) throw new Error(result.error?.code === 'ENOENT'
    ? '未找到 mkcert。请按 docs/mobile.md 安装后重试。'
    : result.stderr || result.error?.message || 'mkcert failed')
  return (result.stdout || '').trim()
}
try {
  mkdirSync(directory, { recursive: true })
  run(['-install'])
  run(['-cert-file', join(directory, 'cert.pem'), '-key-file', join(directory, 'key.pem'), ip, 'localhost', '127.0.0.1'])
  // Copy public bytes without inheriting Windows EFS encryption onto a phone file.
  writeFileSync(join(directory, 'phone-rootCA.crt'), readFileSync(join(run(['-CAROOT']), 'rootCA.pem')))
  writeFileSync(join(directory, 'config.json'), JSON.stringify({ ip }, null, 2) + '\n')
  console.log('HTTPS 已配置。把 .local/mobile/phone-rootCA.crt 传到手机并信任，然后运行 npm run dev:mobile。\n不要分享 key.pem 或 rootCA-key.pem。防火墙和手机安装步骤见 docs/mobile.md。')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
