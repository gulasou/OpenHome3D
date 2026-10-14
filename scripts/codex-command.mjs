import { statSync } from 'node:fs'
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path'

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Resolve Windows npm shims without sending prompts or paths through a shell. */
export function codexCommand(bin = process.env.HOME3D_CODEX_BIN || 'codex') {
  if (process.platform !== 'win32') return { file: bin, args: [] }

  let entry = bin
  if (isAbsolute(bin) || /[/\\]/.test(bin)) {
    entry = resolve(bin)
  } else {
    const names = extname(bin) ? [bin] : [`${bin}.exe`, `${bin}.cmd`, `${bin}.ps1`, bin]
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path')
    const directories = (process.env[pathKey] || '').split(delimiter).filter(Boolean)
    const candidates = directories.flatMap((dir) => names.map((name) => join(dir.replace(/^"|"$/g, ''), name)))
    entry = candidates.find(isFile) || bin
  }

  if (/\.(?:mjs|cjs|js)$/i.test(entry)) return { file: process.execPath, args: [resolve(entry)] }

  // npm's codex.cmd/codex.ps1 only wrap this JS launcher. Let Node run it;
  // the installed package selects its own native executable and environment.
  if (/^codex(?:\.cmd|\.ps1)?$/i.test(basename(entry)) && isFile(entry)) {
    const script = join(dirname(entry), 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    if (isFile(script)) return { file: process.execPath, args: [resolve(script)] }
  }

  if (/\.(?:cmd|bat|ps1)$/i.test(entry)) {
    const error = new Error('Cannot launch this Codex script directly on Windows; set HOME3D_CODEX_BIN to codex.exe or the installed @openai/codex/bin/codex.js')
    error.code = 'CODEX_LAUNCHER'
    throw error
  }
  return { file: entry, args: [] }
}
