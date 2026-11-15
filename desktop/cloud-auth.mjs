import { promises as fs } from 'node:fs'
import { join } from 'node:path'

/** Only cloud sessions use this file; legacy accounts.json/auth.bin stay untouched. */
export async function desktopAccountStorage(dataDir, encryptor) {
  const file = join(dataDir, 'cloud-auth.bin')
  let values = {}, remember = false
  if (encryptor) {
    try { values = JSON.parse(encryptor.decrypt(await fs.readFile(file, 'utf8'))); remember = true }
    catch (error) { if (error.code !== 'ENOENT') await fs.rm(file, { force: true }) }
  }
  let writing = Promise.resolve()
  const save = () => {
    const snapshot = remember && encryptor ? encryptor.encrypt(JSON.stringify(values)) : null
    const run = writing.then(async () => {
      if (snapshot === null) return fs.rm(file, { force: true })
      const temporary = `${file}.tmp`
      await fs.writeFile(temporary, snapshot, { mode: 0o600 })
      await fs.rename(temporary, file)
    })
    writing = run.catch(() => {})
    return run
  }
  return {
    getItem(key) { return values[key] ?? null },
    async setItem(key, value) { values[key] = value; await save() },
    async removeItem(key) { delete values[key]; await save() },
    async remember(value) { remember = value === true; await save() },
  }
}
