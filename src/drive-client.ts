import type { DriveAccount, DriveCopy, DriveUpload } from './drive-state.ts'

const files = 'https://www.googleapis.com/drive/v3/files'
const flag = 'ledger-v1'
const fields = 'id,createdTime,description,appProperties,trashed'
const api = '/api/google-drive/session'

export class ReconnectDriveError extends Error {}

interface Session {
  account: DriveAccount
  token: string
  expiresAt: number
}
let active: Session | null = null

export function forgetDriveSession() { active = null }

export async function driveSession() {
  if (active && active.expiresAt > Date.now() + 60_000) return active
  const result = await fetch(api, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout?.(28000) })
  if (result.status === 401) throw new ReconnectDriveError('Reconnect Google Drive to continue.')
  if (!result.ok || !result.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Google Drive could not be reached. Try again shortly.')
  }
  const { account, token, expiresIn } = await result.json()
  if (!account?.sub || !account.email || !token || !Number.isFinite(expiresIn)) {
    throw new Error('Google Drive could not be connected.')
  }
  active = { account, token, expiresAt: Date.now() + expiresIn * 1000 }
  return active
}

export async function disconnectDriveSession() {
  const result = await fetch(api, { method: 'DELETE', cache: 'no-store', signal: AbortSignal.timeout?.(8000) })
  if (!result.ok) throw new Error('Could not disconnect Google Drive. Try again.')
  forgetDriveSession()
}

async function request(session: Session, endpoint: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('Authorization', 'Bearer ' + session.token)
  const result = await fetch(endpoint, {
    ...init, headers, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout?.(45000),
  })
  if (result.status === 401) forgetDriveSession()
  return result
}

function failed(result: Response) {
  return new Error(result.status === 401 ? 'Drive access expired. Retrying shortly.' :
    'Google Drive could not complete the request. You can retry in Settings.')
}

const isFileId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value)

function parseCopy(file: { id?: string; description?: string; createdTime?: string; trashed?: boolean; appProperties?: Record<string, string> }): DriveCopy {
  if (!isFileId(file.id) || !file.createdTime || !Number.isFinite(Date.parse(file.createdTime)) ||
      file.trashed || file.appProperties?.profitTracker !== flag) throw new Error('A Drive backup is missing its file details.')
  const parents: unknown = JSON.parse(file.description ?? '[]')
  if (!Array.isArray(parents) || !parents.every(isFileId) || parents.includes(file.id)) {
    throw new Error('A Drive backup has invalid file details.')
  }
  return { id: file.id, createdTime: file.createdTime, parents }
}

export async function listDriveCopies(session: Session) {
  const query = new URLSearchParams({
    q: "trashed = false and appProperties has { key='profitTracker' and value='" + flag + "' }",
    spaces: 'drive', pageSize: '1000', fields: 'nextPageToken,incompleteSearch,files(' + fields + ')',
  })
  const found = new Map<string, DriveCopy>()
  do {
    const result = await request(session, files + '?' + query)
    if (!result.ok) throw failed(result)
    const page = await result.json()
    if (page.incompleteSearch) throw new Error('Google Drive returned an incomplete backup list. Try again.')
    for (const file of page.files ?? []) {
      const copy = parseCopy(file)
      found.set(copy.id, copy)
    }
    if (!page.nextPageToken) break
    query.set('pageToken', page.nextPageToken)
  } while (true)
  return [...found.values()].sort((a, b) => b.createdTime.localeCompare(a.createdTime) || a.id.localeCompare(b.id))
}

export async function reserveDriveFile(session: Session) {
  const result = await request(session, files + '/generateIds?count=1&space=drive&type=files')
  if (!result.ok) throw failed(result)
  const id = (await result.json()).ids?.[0]
  if (!isFileId(id)) throw new Error('Google Drive could not reserve a backup file.')
  return id
}

export async function getDriveCopy(session: Session, id: string) {
  const result = await request(session, files + '/' + encodeURIComponent(id) + '?fields=' + encodeURIComponent(fields))
  if (result.status === 404) return null
  if (!result.ok) throw failed(result)
  const file = await result.json()
  return file.trashed ? null : parseCopy(file)
}

export async function uploadDriveCopy(session: Session, upload: DriveUpload) {
  const name = 'Profit Tracker backup ' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt'
  const boundary = 'profit-tracker-' + crypto.randomUUID()
  const metadata = {
    id: upload.id, name, mimeType: 'text/plain', description: JSON.stringify(upload.parents),
    appProperties: { profitTracker: flag },
  }
  const data = new Blob([upload.backup], { type: 'text/plain' })
  const endpoint = 'https://www.googleapis.com/upload/drive/v3/files?fields=' + encodeURIComponent(fields)
  let result: Response
  if (data.size > 5_000_000) {
    result = await request(session, endpoint + '&uploadType=resumable', {
      method: 'POST', headers: {
        'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': data.type, 'X-Upload-Content-Length': String(data.size),
      }, body: JSON.stringify(metadata),
    })
    if (result.ok) {
      const location = result.headers.get('Location')
      if (!location || new URL(location).origin !== 'https://www.googleapis.com') throw new Error('Drive did not return a valid upload address.')
      result = await request(session, location, { method: 'PUT', body: data })
    }
  } else {
    const body = new Blob([
      '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
      JSON.stringify(metadata), '\r\n--' + boundary + '\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n',
      data, '\r\n--' + boundary + '--\r\n',
    ])
    result = await request(session, endpoint + '&uploadType=multipart', {
      method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body,
    })
  }
  if (result.status === 409) {
    const existing = await getDriveCopy(session, upload.id)
    if (existing) return existing
  }
  if (!result.ok) throw failed(result)
  return parseCopy(await result.json())
}

export async function downloadDriveCopy(session: Session, id: string) {
  const result = await request(session, files + '/' + encodeURIComponent(id) + '?alt=media')
  if (!result.ok) throw failed(result)
  return result.text()
}
