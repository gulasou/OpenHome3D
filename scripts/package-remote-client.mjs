import { spawn } from 'node:child_process'
// Keep the regular/local installer unchanged; only this build enables remote AI.
const child = spawn(process.execPath, [process.env.npm_execpath, 'run', 'dist:win', '--', ...process.argv.slice(2)], {
  env: { ...process.env, VITE_REMOTE_AI: 'true' }, stdio: 'inherit', windowsHide: true,
})
child.on('error', () => { process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
