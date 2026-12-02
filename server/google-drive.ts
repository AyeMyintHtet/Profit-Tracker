import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { driveCallback, driveOrigin, driveScope } from '../src/drive-config.ts'
import type { DriveAccount } from '../src/drive-state.ts'

const stateCookie = '__Host-profit-drive-state'
const sessionCookie = '__Host-profit-drive'
const sessionAge = 90 * 24 * 60 * 60
const stateAge = 600
const tokenEndpoint = 'https://oauth2.googleapis.com/token'

function configuration() {
  const id = process.env.GOOGLE_CLIENT_ID
  const secret = process.env.GOOGLE_CLIENT_SECRET
  if (!id || !secret) return null
  return { id, secret, key: createHash('sha256').update('profit-tracker:drive-session:v1\0').update(secret).digest() }
}
type Configuration = NonNullable<ReturnType<typeof configuration>>

function pack(value: object, name: string, key: Buffer) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(name))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}

function unpack<T>(request: Request, name: string, key: Buffer) {
  const cookie = request.headers.get('cookie')?.split(/;\s*/).find(part => part.startsWith(name + '='))
  if (!cookie) return null
  try {
    const data = Buffer.from(cookie.slice(name.length + 1), 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    decipher.setAAD(Buffer.from(name))
    decipher.setAuthTag(data.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')) as T
  } catch { return null }
}

function cookie(name: string, value: string, age: number) {
  return name + '=' + value + '; Path=/; Max-Age=' + age + '; HttpOnly; Secure; SameSite=Lax'
}

function redirect(location: string, cookies: string[] = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  for (const value of cookies) headers.append('Set-Cookie', value)
  return new Response(null, { status: 303, headers })
}

function response(body: object, status = 200, newCookie?: string) {
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  if (newCookie) headers.append('Set-Cookie', newCookie)
  return Response.json(body, { status, headers })
}

function matches(a: string, b: string) {
  const first = Buffer.from(a)
  const second = Buffer.from(b)
  return first.length === second.length && timingSafeEqual(first, second)
}

interface Attempt { state: string; verifier: string; expires: number }
interface Connection { account: DriveAccount; refreshToken: string; expires: number }
interface GoogleTokens { access_token?: string; refresh_token?: string; scope?: string; expires_in?: number; error?: string }

function settings(result: 'connected' | 'denied' | 'error') {
  return driveOrigin + '/?drive=' + result + '#/settings'
}

async function exchange(config: Configuration, fields: Record<string, string>) {
  const reply = await fetch(tokenEndpoint, {
    method: 'POST',
    body: new URLSearchParams({ client_id: config.id, client_secret: config.secret, ...fields }),
    signal: AbortSignal.timeout(12000),
  })
  return { ok: reply.ok, tokens: await reply.json() as GoogleTokens }
}

export function connectDrive(request: Request) {
  if (request.method !== 'GET') return response({ error: 'Method not allowed.' }, 405)
  if (new URL(request.url).origin !== driveOrigin) return response({ error: 'Open Profit Tracker on its production address to connect Drive.' }, 400)
  const config = configuration()
  if (!config) return redirect(settings('error'))
  const attempt = {
    state: randomBytes(32).toString('base64url'), verifier: randomBytes(48).toString('base64url'),
    expires: Date.now() + stateAge * 1000,
  }
  const destination = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  destination.search = new URLSearchParams({
    client_id: config.id, redirect_uri: driveCallback, response_type: 'code',
    scope: 'openid email ' + driveScope, access_type: 'offline', prompt: 'select_account consent',
    state: attempt.state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
  }).toString()
  return redirect(destination.toString(), [cookie(stateCookie, pack(attempt, stateCookie, config.key), stateAge)])
}

export async function driveAuthorizationCallback(request: Request) {
  const url = new URL(request.url)
  const clear = cookie(stateCookie, '', 0)
  if (request.method !== 'GET' || url.origin !== driveOrigin) return response({ error: 'Invalid callback.' }, 400)
  const config = configuration()
  if (!config) return redirect(settings('error'), [clear])
  const attempt = unpack<Attempt>(request, stateCookie, config.key)
  const state = url.searchParams.get('state')
  const code = url.searchParams.get('code')
  if (!attempt || attempt.expires < Date.now() || !state || !matches(state, attempt.state)) {
    return redirect(settings('error'), [clear])
  }
  if (!code) return redirect(settings(url.searchParams.get('error') === 'access_denied' ? 'denied' : 'error'), [clear])
  try {
    const { ok, tokens } = await exchange(config, {
      grant_type: 'authorization_code', code, redirect_uri: driveCallback, code_verifier: attempt.verifier,
    })
    if (!ok || !tokens.access_token || !tokens.refresh_token || !tokens.scope?.split(' ').includes(driveScope)) {
      return redirect(settings('error'), [clear])
    }
    const profile = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + tokens.access_token }, signal: AbortSignal.timeout(12000),
    })
    if (!profile.ok) return redirect(settings('error'), [clear])
    const { sub, email, email_verified } = await profile.json() as { sub?: string; email?: string; email_verified?: boolean }
    if (!sub || !email || !email_verified) return redirect(settings('error'), [clear])
    const connection: Connection = { account: { sub, email }, refreshToken: tokens.refresh_token, expires: Date.now() + sessionAge * 1000 }
    return redirect(settings('connected'), [clear, cookie(sessionCookie, pack(connection, sessionCookie, config.key), sessionAge)])
  } catch { return redirect(settings('error'), [clear]) }
}

export async function driveSession(request: Request) {
  if (request.method !== 'POST' && request.method !== 'DELETE') return response({ error: 'Method not allowed.' }, 405)
  if (new URL(request.url).origin !== driveOrigin || request.headers.get('origin') !== driveOrigin) {
    return response({ error: 'Open Profit Tracker on its production address to connect Drive.' }, 403)
  }
  if (request.method === 'DELETE') return response({}, 200, cookie(sessionCookie, '', 0))
  const config = configuration()
  if (!config) return response({ error: 'Google Drive is unavailable on this deployment.' }, 503)
  const connection = unpack<Connection>(request, sessionCookie, config.key)
  if (!connection || connection.expires <= Date.now()) return response({ error: 'Reconnect Google Drive to continue.' }, 401)
  try {
    const { ok, tokens } = await exchange(config, { grant_type: 'refresh_token', refresh_token: connection.refreshToken })
    if (tokens.error === 'invalid_grant') return response({ error: 'Reconnect Google Drive to continue.' }, 401, cookie(sessionCookie, '', 0))
    if (!ok || !tokens.access_token || !tokens.expires_in) return response({ error: 'Google Drive could not be reached. Try again shortly.' }, 502)
    const rotated = tokens.refresh_token ? cookie(sessionCookie, pack({
      ...connection, refreshToken: tokens.refresh_token,
    }, sessionCookie, config.key), Math.max(0, Math.ceil((connection.expires - Date.now()) / 1000))) : undefined
    return response({ account: connection.account, token: tokens.access_token, expiresIn: tokens.expires_in }, 200, rotated)
  } catch { return response({ error: 'Google Drive could not be reached. Try again shortly.' }, 502) }
}
