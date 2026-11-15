/** In-memory Supabase HTTP fixture. No email, credentials or external network. */
export function accountService({ codeLength = 6 } = {}) {
  const users = new Map(), sessions = new Map(), used = new Set()
  const calls = []
  let index = 0, offline = false, rateLimit = false, instantConfirm = false
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'x-supabase-api-version': '2024-01-01' } })
  const failure = (code, status = 400) => reply({ code, msg: 'upstream-private-detail' }, status)
  const session = (user, recovery = false) => {
    const id = ++index
    const jwt = `e30.${Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now()/1000) + 3600 })).toString('base64url')}.signature${id}`
    const value = { user: structuredClone(user), access_token: jwt, refresh_token: `private-refresh-${id}`, token_type: 'bearer', expires_in: 3600, recovery }
    sessions.set(jwt, value)
    return value
  }
  const fetch = async (input, options = {}) => {
    const url = new URL(String(input)), method = options.method ?? 'GET'
    const body = options.body ? JSON.parse(options.body) : {}
    const headers = new Headers(options.headers)
    calls.push({ url: url.href, method, body, headers })
    if (offline) return failure('network_error', 503)
    if (rateLimit) return failure('over_email_send_rate_limit', 429)
    const email = body.email
    const user = users.get(email)
    if (url.pathname === '/auth/v1/signup') {
      const value = { id: `00000000-0000-4000-8000-${String(users.size+1).padStart(12,'0')}`, email, password: body.password,
        email_confirmed_at: instantConfirm ? new Date().toISOString() : null, aud: 'authenticated', role: 'authenticated', user_metadata: body.data ?? {}, app_metadata: {} }
      if (!user) users.set(email, value)
      const { password, ...publicUser } = user ?? value
      return instantConfirm ? reply(session(publicUser)) : reply(publicUser)
    }
    if (url.pathname === '/auth/v1/resend' || url.pathname === '/auth/v1/recover') return reply({})
    if (url.pathname === '/auth/v1/verify') {
      const expected = (body.type === 'signup' ? '1' : '2').repeat(codeLength)
      const key = `${email}:${body.type}:${body.token}`
      if (!user || body.token !== expected || used.has(key)) return failure('otp_expired', 403)
      used.add(key); user.email_confirmed_at = new Date().toISOString()
      const { password, ...publicUser } = user
      return reply(session(publicUser, body.type === 'recovery'))
    }
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'refresh_token') {
        const previous = [...sessions.values()].find(value => value.refresh_token === body.refresh_token)
        return previous ? reply(session(previous.user)) : failure('refresh_token_not_found', 400)
      }
      if (!user || user.password !== body.password) return failure('invalid_credentials', 400)
      if (!user.email_confirmed_at) return failure('email_not_confirmed', 400)
      const { password, ...publicUser } = user
      return reply(session(publicUser))
    }
    const access = headers.get('authorization')?.replace('Bearer ', '')
    const active = sessions.get(access)
    if (url.pathname === '/auth/v1/user') {
      if (!active) return failure('bad_jwt', 401)
      const stored = users.get(active.user.email)
      if (method === 'PUT') {
        if (body.password) stored.password = body.password
        if (body.data) stored.user_metadata = { ...stored.user_metadata, ...body.data }
      }
      const { password, ...publicUser } = stored
      return reply(publicUser)
    }
    if (url.pathname === '/auth/v1/logout') {
      if (active) for (const [token, value] of sessions) {
        if (url.searchParams.get('scope') === 'global' ? value.user.id === active.user.id : token === access) sessions.delete(token)
      }
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected mock route: ${method} ${url.pathname}`)
  }
  return { fetch, calls, users, sessions, setOffline(value) { offline = value }, setRateLimit(value) { rateLimit = value }, setInstantConfirm(value) { instantConfirm = value } }
}
