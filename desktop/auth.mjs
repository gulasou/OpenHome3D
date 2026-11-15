import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
const SCRYPT = { N: 16384, r: 8, p: 1, length: 64 }
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000
const MAX_FAILURES = 5
const LOCK_MS = 15 * 60 * 1000
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export class AuthError extends Error {
  constructor(message, status = 400, code = 'error') {
    super(message)
    this.status = status
    this.code = code
  }
}

const hashToken = token => createHash('sha256').update(token).digest('hex')
const normalizeEmail = value => String(value ?? '').trim().toLowerCase()
const profile = user => ({ id: user.id, email: user.email, nickname: user.nickname })

function cleanNickname(value, email) {
  const fallback = email.split('@')[0]?.slice(0, 20) || '本机用户'
  const nickname = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20)
  return nickname || fallback
}

function validEmail(email) {
  return email.length <= 254 && EMAIL.test(email)
}

function validPassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128
}

async function passwordHash(password) {
  const salt = randomBytes(16)
  const key = await scrypt(password, salt, SCRYPT.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 })
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${Buffer.from(key).toString('base64')}`
}

async function passwordMatches(password, stored) {
  try {
    const [algorithm, n, r, p, salt, hash] = String(stored).split('$')
    if (algorithm !== 'scrypt' || !salt || !hash) return false
    const expected = Buffer.from(hash, 'base64')
    const actual = Buffer.from(await scrypt(password, Buffer.from(salt, 'base64'), expected.length,
      { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 }))
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch { return false }
}

/**
 * Local-only email accounts for the Windows desktop app. Passwords are scrypt
 * hashes; the JSON store never contains plaintext passwords or session tokens.
 */
export function createLocalAuth({ dataDir, encryptor = null, now = () => Date.now() } = {}) {
  const accountFile = join(dataDir, 'accounts.json')
  const rememberFile = join(dataDir, 'auth.bin')
  let data = { version: 1, users: [], sessions: [] }
  let current = null
  let unavailable = null
  let writing = Promise.resolve()
  const failures = new Map()

  const save = () => {
    const snapshot = JSON.stringify(data, null, 2)
    const run = writing.then(async () => {
      const temporary = `${accountFile}.${process.pid}.tmp`
      await fs.writeFile(temporary, snapshot, { mode: 0o600 })
      await fs.rename(temporary, accountFile)
    })
    writing = run.catch(() => {})
    return run
  }
  const rememberWrite = async token => {
    if (!encryptor) return
    const encrypted = encryptor.encrypt(JSON.stringify({ token }))
    await fs.writeFile(rememberFile, encrypted, { mode: 0o600 })
  }
  const rememberClear = async () => { await fs.rm(rememberFile, { force: true }) }
  const currentUser = () => {
    if (!current) return null
    const session = data.sessions.find(value => value.tokenHash === hashToken(current.token))
    const user = session && data.users.find(value => value.id === session.userId)
    return session && user && Date.parse(session.expiresAt) > now() ? user : null
  }
  const createSession = async (userId, remember) => {
    const token = randomBytes(32).toString('base64url')
    data.sessions.push({ tokenHash: hashToken(token), userId, createdAt: new Date(now()).toISOString(), expiresAt: new Date(now() + SESSION_TTL).toISOString() })
    current = { token }
    await save()
    if (remember) {
      try { await rememberWrite(token) } catch { await rememberClear() }
    } else await rememberClear()
  }
  const requireUser = () => {
    if (unavailable) throw unavailable
    const user = currentUser()
    if (!user) throw new AuthError('请先登录 / Sign in first', 401, 'unauthorized')
    return user
  }
  const checkLock = email => {
    const entry = failures.get(email)
    if (!entry) return
    if (entry.until > now()) throw new AuthError('尝试次数过多，请稍后再试 / Too many attempts', 423, 'locked')
    if (entry.until) failures.delete(email)
  }
  const fail = email => {
    const entry = failures.get(email) ?? { count: 0, until: 0 }
    entry.count += 1
    if (entry.count >= MAX_FAILURES) { entry.until = now() + LOCK_MS; entry.count = 0 }
    failures.set(email, entry)
  }
  const cleanup = () => {
    const currentTime = now()
    data.sessions = data.sessions.filter(session => Date.parse(session.expiresAt) > currentTime)
    if (current && !data.sessions.some(session => session.tokenHash === hashToken(current.token))) current = null
  }

  return {
    async init() {
      try {
        await fs.mkdir(dataDir, { recursive: true, mode: 0o700 })
        try {
          const parsed = JSON.parse(await fs.readFile(accountFile, 'utf8'))
          if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.users) || !Array.isArray(parsed.sessions)) throw new Error('invalid account store')
          data = parsed
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
        cleanup()
        if (encryptor) {
          try {
            const token = JSON.parse(encryptor.decrypt(await fs.readFile(rememberFile, 'utf8'))).token
            if (typeof token === 'string') {
              const session = data.sessions.find(value => value.tokenHash === hashToken(token))
              if (session) current = { token }
              else await rememberClear()
            }
          } catch (error) {
            if (error.code !== 'ENOENT') await rememberClear()
          }
        }
        await save()
      } catch (error) {
        unavailable = new AuthError(`本机账号数据不可用 / Local account data unavailable: ${error.message}`, 503, 'unavailable')
        throw unavailable
      }
    },

    status() {
      if (unavailable) throw unavailable
      cleanup()
      const user = currentUser()
      if (!user) current = null
      return { user: user ? profile(user) : null }
    },

    async register({ email, password, nickname, remember = true } = {}) {
      if (unavailable) throw unavailable
      const normalized = normalizeEmail(email)
      if (!validEmail(normalized)) throw new AuthError('请输入有效邮箱 / Enter a valid email', 400, 'invalid-email')
      if (!validPassword(password)) throw new AuthError('密码需为 8–128 个字符 / Password must be 8–128 characters', 400, 'invalid-password')
      if (data.users.some(user => user.email === normalized)) throw new AuthError('该邮箱已注册 / Email already registered', 409, 'duplicate-email')
      const user = {
        id: randomUUID(), email: normalized, nickname: cleanNickname(nickname, normalized),
        passwordHash: await passwordHash(password), createdAt: new Date(now()).toISOString(), lastLoginAt: new Date(now()).toISOString(),
      }
      data.users.push(user)
      await createSession(user.id, remember)
      return profile(user)
    },

    async login({ email, password, remember = true } = {}) {
      if (unavailable) throw unavailable
      const normalized = normalizeEmail(email)
      if (!validEmail(normalized) || typeof password !== 'string') throw new AuthError('邮箱或密码错误 / Wrong email or password', 401, 'invalid-credentials')
      checkLock(normalized)
      const user = data.users.find(value => value.email === normalized)
      if (!user || !(await passwordMatches(password, user.passwordHash))) {
        fail(normalized)
        throw new AuthError('邮箱或密码错误 / Wrong email or password', 401, 'invalid-credentials')
      }
      failures.delete(normalized)
      user.lastLoginAt = new Date(now()).toISOString()
      await createSession(user.id, remember)
      return profile(user)
    },

    async logout() {
      if (unavailable) throw unavailable
      if (current) data.sessions = data.sessions.filter(session => session.tokenHash !== hashToken(current.token))
      current = null
      await rememberClear()
      await save()
    },

    async updateNickname({ nickname } = {}) {
      const user = requireUser()
      user.nickname = cleanNickname(nickname, user.email)
      await save()
      return profile(user)
    },

    async deleteAccount({ password } = {}) {
      const user = requireUser()
      if (!(await passwordMatches(String(password ?? ''), user.passwordHash))) throw new AuthError('密码不正确 / Wrong password', 401, 'invalid-credentials')
      data.users = data.users.filter(value => value.id !== user.id)
      data.sessions = data.sessions.filter(value => value.userId !== user.id)
      current = null
      await rememberClear()
      await save()
    },
  }
}
