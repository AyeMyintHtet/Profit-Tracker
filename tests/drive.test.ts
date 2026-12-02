import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDB } from 'idb'
import ts from 'typescript'
import { connectDrive, driveAuthorizationCallback, driveSession as sessionEndpoint } from '../server/google-drive.ts'
import { driveCallback, driveOrigin, driveScope } from '../src/drive-config.ts'
import { forgetDriveSession } from '../src/drive-client.ts'
import { driveHeads } from '../src/drive-state.ts'
import { syncDrive } from '../src/drive-sync.ts'
import { emptyLedger } from '../src/model.ts'
import { makeDraft, postDraft } from '../src/ledger.ts'
import { confirmDraft, readDriveState, readRecords, saveDraft, startDraft, updateDriveState } from '../src/storage.ts'

test('the emitted JavaScript for all three Vercel OAuth routes loads in Node', async context => {
  const output = await mkdtemp(join(tmpdir(), 'profit-tracker-oauth-'))
  context.after(() => rm(output, { recursive: true, force: true }))
  await writeFile(join(output, 'package.json'), JSON.stringify({ type: 'module' }))

  const root = fileURLToPath(new URL('../', import.meta.url))
  const configuration = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile)
  assert.equal(configuration.error, undefined)
  const { options, errors } = ts.convertCompilerOptionsFromJson(configuration.config.compilerOptions, root)
  assert.deepEqual(errors, [])
  const routes = ['connect', 'callback', 'session'].map(route => 'api/google-drive/' + route)
  const program = ts.createProgram(routes.map(route => join(root, route + '.ts')), {
    ...options, noEmit: false, noEmitOnError: true, rootDir: root, outDir: output,
  })
  const { emitSkipped, diagnostics } = program.emit()
  assert.equal(emitSkipped, false, diagnostics.map(issue => ts.flattenDiagnosticMessageText(issue.messageText, '\n')).join('\n'))

  for (const route of routes) {
    const handler = await import(pathToFileURL(join(output, route + '.js')).href)
    assert.equal(typeof handler.default.fetch, 'function')
  }
})

test('OAuth checks callback state, encrypts the refresh token and protects the session endpoint', async context => {
  const { mock } = context
  for (const [key, value] of Object.entries({ GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-client-secret' })) {
    const previous = process.env[key]
    process.env[key] = value
    context.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  const connected = connectDrive(new Request(driveOrigin + '/api/google-drive/connect'))
  assert.equal(connected.status, 303)
  const authorize = new URL(connected.headers.get('location')!)
  assert.equal(authorize.searchParams.get('redirect_uri'), driveCallback)
  assert.equal(authorize.searchParams.get('access_type'), 'offline')
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
  const oauthCookie = connected.headers.getSetCookie()[0].split(';')[0]
  const fetch = mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input.includes('usercontent') || input.includes('userinfo')) {
      return Response.json({ sub: 'test-account', email: 'test@example.test', email_verified: true })
    }
    const form = init?.body as URLSearchParams
    if (form.get('grant_type') === 'authorization_code') {
      assert.equal(form.get('redirect_uri'), driveCallback)
      assert.ok(form.get('code_verifier'))
      return Response.json({ access_token: 'access-1', refresh_token: 'private-refresh-token', scope: driveScope })
    }
    assert.equal(form.get('refresh_token'), 'private-refresh-token')
    return Response.json({ access_token: 'access-2', expires_in: 3600 })
  })

  const fail = await driveAuthorizationCallback(new Request(driveCallback + '?state=wrong&code=code', { headers: { cookie: oauthCookie } }))
  assert.match(fail.headers.get('location')!, /drive=error/)
  assert.equal(fetch.mock.callCount(), 0)
  const callback = await driveAuthorizationCallback(new Request(driveCallback + '?state=' + authorize.searchParams.get('state') + '&code=code', {
    headers: { cookie: oauthCookie },
  }))
  assert.match(callback.headers.get('location')!, /drive=connected/)
  const sessionCookie = callback.headers.getSetCookie().find(value => value.startsWith('__Host-profit-drive='))!
  assert.match(sessionCookie, /HttpOnly; Secure; SameSite=Lax/)
  assert.doesNotMatch(sessionCookie, /private-refresh-token/)

  const endpoint = driveOrigin + '/api/google-drive/session'
  const cookie = sessionCookie.split(';')[0]
  const denied = await sessionEndpoint(new Request(endpoint, { method: 'POST', headers: { origin: 'https://other.example', cookie } }))
  assert.equal(denied.status, 403)
  const response = await sessionEndpoint(new Request(endpoint, { method: 'POST', headers: { origin: driveOrigin, cookie } }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), {
    account: { sub: 'test-account', email: 'test@example.test' }, token: 'access-2', expiresIn: 3600,
  })
})

test('Drive retry acknowledges an existing upload and another device’s copy needs an explicit choice', async context => {
  const { mock } = context
  forgetDriveSession()
  context.after(forgetDriveSession)
  const previous = await openDB('profit-tracker', 1, {
    upgrade(db) {
      db.createObjectStore('ledger')
      db.createObjectStore('drafts', { keyPath: 'id' })
    },
  })
  const ledger = emptyLedger()
  const expense = { ...makeDraft('expense', ledger), description: 'Existing expense', amount: '12' }
  await previous.put('ledger', postDraft(ledger, expense), 'current')
  previous.close()
  await updateDriveState(state => ({ ...state, enabled: true }))
  assert.equal((await readRecords()).ledger.expenses[0].id, expense.id)
  async function buy(product: string) {
    const draft = await startDraft('stock')
    assert.equal(draft.kind, 'stock')
    await saveDraft({ ...draft, product, revision: 1 }, 0)
    await confirmDraft(draft.id, 1, () => false)
  }
  await buy('Bag')

  type File = { id: string; createdTime: string; description: string; appProperties: { profitTracker: string } }
  const files = new Map<string, File>()
  let uploads = 0
  let generated = 0
  mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input === '/api/google-drive/session') {
      return Response.json({ account: { sub: 'test-account', email: 'test@example.test' }, token: 'token', expiresIn: 3600 })
    }
    const url = new URL(input)
    if (url.pathname.endsWith('/generateIds')) return Response.json({ ids: ['file-' + ++generated] })
    if (url.pathname === '/drive/v3/files') return Response.json({ files: [...files.values()] })
    if (url.pathname.startsWith('/drive/v3/files/')) {
      const file = files.get(url.pathname.split('/').at(-1)!)
      return file ? Response.json(file) : new Response(null, { status: 404 })
    }
    if (url.pathname === '/upload/drive/v3/files') {
      const body = await (init?.body as Blob).text()
      const metadata = JSON.parse(body.split('\r\n')[3]) as File
      const copy = { ...metadata, createdTime: new Date().toISOString() }
      files.set(copy.id, copy)
      assert.match(body, /Bag/)
      assert.match(body, /Existing expense/)
      return ++uploads === 1 ? new Response(null, { status: 503 }) : Response.json(copy)
    }
    throw new Error('Unexpected Drive request: ' + url.pathname)
  })

  await assert.rejects(syncDrive(undefined, () => {}), /could not complete/)
  assert.equal((await readDriveState()).upload?.id, 'file-1')
  assert.ok((await readDriveState()).queued)
  const retried = await syncDrive(undefined, () => {})
  assert.equal(uploads, 1)
  assert.equal(retried.state.queued, null)
  assert.equal(retried.state.lastBackup?.id, 'file-1')

  files.set('other-device', {
    id: 'other-device', createdTime: new Date().toISOString(), description: '["file-1"]', appProperties: { profitTracker: 'ledger-v1' },
  })
  await buy('Hat')
  const conflict = await syncDrive(undefined, () => {})
  assert.equal(conflict.conflict, true)
  assert.equal(uploads, 1)
  assert.deepEqual(driveHeads(conflict.copies), ['other-device'])
  const kept = await syncDrive({ parents: ['other-device'], revision: conflict.state.revision }, () => {})
  assert.equal(kept.conflict, false)
  assert.equal(kept.state.lastBackup?.id, 'file-2')
  assert.equal(kept.state.queued, null)
  assert.equal(files.size, 3)
})
