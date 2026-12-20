import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const serverEntry = join(root, 'web-build', 'server.cjs')

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      server.close((err) => {
        if (err) reject(err)
        else resolvePort(addr.port)
      })
    })
  })
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode})`)
    try {
      const res = await fetch(`${baseUrl}/health`)
      if (res.ok) return
    } catch {
      await new Promise((r) => setTimeout(r, 150))
    }
  }
  throw new Error('Timed out waiting for /health')
}

async function startServer(envOverrides) {
  const port = await getFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, [serverEntry], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), ...envOverrides },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
  try {
    await waitForHealth(baseUrl, child)
  } catch (error) {
    child.kill()
    throw new Error(`${error.message}\n${stderr}`)
  }
  return { baseUrl, child }
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return
  await new Promise((resolveStop) => {
    child.once('exit', () => resolveStop())
    child.kill('SIGTERM')
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL') }, 3000).unref()
  })
}

function extractCookie(response) {
  const raw = response.headers.getSetCookie?.() ?? []
  const session = raw.find((item) => item.startsWith('tijori_session='))
  return session ? session.split(';')[0] : ''
}

async function api(baseUrl, path, { method = 'GET', body, cookie } = {}) {
  const headers = new Headers()
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  if (cookie) headers.set('Cookie', cookie)
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function waitForCondition(fn, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function waitForNextSseEvent(url, targetEvent, headers = {}, timeoutMs = 8000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const response = await fetch(url, { headers, signal: controller.signal })
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()

  const wait = (async () => {
    let buffer = ''
    try {
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read()
        if (done) throw new Error(`SSE stream closed before receiving ${targetEvent}`)
        buffer += decoder.decode(value, { stream: true })
        const chunks = buffer.split(/\r?\n\r?\n/)
        buffer = chunks.pop() ?? ''
        for (const chunk of chunks) {
          if (chunk.startsWith(':')) continue
          const eventLine = chunk.split(/\r?\n/).find((line) => line.startsWith('event:'))
          if (eventLine && eventLine.slice(6).trim() === targetEvent) {
            return chunk
          }
        }
      }
      throw new Error(`Timed out waiting for SSE event ${targetEvent}`)
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  })()

  return { wait, ready: Promise.resolve() }
}

let tempDir
let webServer
let desktopServer
let webCookie
let desktopProductId

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'tijori-live-sync-test-'))
  const desktopDbPath = join(tempDir, 'desktop.db')
  const { applyPrismaMigrationsToSqlite } = await import('../apps/api/dist/tenant-db.js')
  applyPrismaMigrationsToSqlite(desktopDbPath, join(root, 'prisma', 'migrations'))

  webServer = await startServer({
    TIJORI_MODE: 'web',
    TIJORI_DATA_DIR: join(tempDir, 'web-data'),
    TIJORI_ALLOW_REGISTRATION: 'true',
    TIJORI_MIGRATIONS_DIR: join(root, 'prisma', 'migrations'),
  })

  desktopServer = await startServer({
    TIJORI_MODE: 'desktop',
    TIJORI_DATA_DIR: join(tempDir, 'desktop-data'),
    DATABASE_URL: `file:${desktopDbPath.replace(/\\/g, '/')}`,
    TIJORI_MIGRATIONS_DIR: join(root, 'prisma', 'migrations'),
  })
})

after(async () => {
  await stopServer(desktopServer?.child)
  await stopServer(webServer?.child)
  if (tempDir) {
    const target = resolve(tempDir)
    assert.equal(dirname(target), resolve(tmpdir()))
    assert.ok(basename(target).startsWith('tijori-live-sync-test-'))
    await rm(target, { recursive: true, force: true })
  }
})

test('desktop app connects to web server and syncs mutations live to browser + SSE', async () => {
  // Desktop creates a new shop workspace on the web server and connects.
  const connectRes = await api(desktopServer.baseUrl, '/api/desktop-sync/connect', {
    method: 'POST',
    body: {
      serverUrl: webServer.baseUrl,
      mode: 'register',
      workspaceName: 'Royal Gold House',
      ownerName: 'Royal Owner',
      email: 'owner@royal.test',
      password: 'RoyalPassword123!',
    },
  })
  assert.equal(connectRes.status, 200)
  const connectData = await connectRes.json()
  assert.equal(connectData.connected, true)
  assert.equal(connectData.state, 'connected')
  assert.equal(connectData.workspaceName, 'Royal Gold House')

  // Browser logs into the same shop workspace.
  const loginRes = await api(webServer.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'owner@royal.test', password: 'RoyalPassword123!' },
  })
  assert.equal(loginRes.status, 200)
  webCookie = extractCookie(loginRes)

  // Start listening for SSE data-changed event on the web server (simulating an open browser tab).
  const webSse = await waitForNextSseEvent(`${webServer.baseUrl}/api/sync/events`, 'data-changed', { Cookie: webCookie })
  await new Promise((r) => setTimeout(r, 200))

  // User adds a product and records a stock transfer inside the Microsoft Store desktop app.
  const prodRes = await api(desktopServer.baseUrl, '/api/products', {
    method: 'POST',
    body: {
      sku: 'DT-BANGLE-01',
      barcode: '9001',
      name: 'Desktop Synced Bangle',
      category: 'Bangles',
      metal: 'Gold',
      purity: '22K',
      grossWeight: 12,
      netMetalWeight: 12,
      makingCharge: 1200,
      sellPrice: 95000,
      stock: 5,
    },
  })
  assert.equal(prodRes.status, 200)
  desktopProductId = (await prodRes.json()).product.id

  const transferRes = await api(desktopServer.baseUrl, '/api/stock-transfers', {
    method: 'POST',
    body: { productId: desktopProductId, fromBranch: 'Vault', toBranch: 'Showroom', quantity: 2 },
  })
  assert.equal(transferRes.status, 200)

  // Browser SSE listener must receive live data-changed notification automatically!
  await webSse.wait

  // Both product AND stock transfer must appear on the web server!
  await waitForCondition(async () => {
    const webProducts = (await (await api(webServer.baseUrl, '/api/products', { cookie: webCookie })).json()).products
    const webTransfers = (await (await api(webServer.baseUrl, '/api/stock-transfers', { cookie: webCookie })).json()).transfers
    return (
      webProducts.some((p) => p.sku === 'DT-BANGLE-01' && p.name === 'Desktop Synced Bangle') &&
      webTransfers.some((t) => t.fromBranch === 'Vault' && t.toBranch === 'Showroom' && t.quantity === 2)
    )
  }, 'Desktop product & stock transfer synced live to web server')
})

test('browser changes sync live back into the desktop app with SSE push', async () => {
  // Desktop window SSE listener (simulating open Electron UI).
  const desktopSse = await waitForNextSseEvent(`${desktopServer.baseUrl}/api/sync/events`, 'data-changed')
  await new Promise((r) => setTimeout(r, 200))

  // User adds a product directly in the web browser!
  const webProdRes = await api(webServer.baseUrl, '/api/products', {
    method: 'POST',
    cookie: webCookie,
    body: {
      sku: 'WEB-CHAIN-01',
      barcode: '9002',
      name: 'Browser Added Gold Chain',
      category: 'Chains',
      metal: 'Gold',
      purity: '22K',
      grossWeight: 20,
      netMetalWeight: 20,
      makingCharge: 2000,
      sellPrice: 160000,
      stock: 3,
    },
  })
  assert.equal(webProdRes.status, 200)

  // Desktop app must automatically receive the update over SSE and notify its local window!
  await desktopSse.wait

  const desktopProducts = (await (await api(desktopServer.baseUrl, '/api/products')).json()).products
  assert.ok(desktopProducts.some((p) => p.sku === 'WEB-CHAIN-01' && p.name === 'Browser Added Gold Chain'))
  assert.ok(desktopProducts.some((p) => p.sku === 'DT-BANGLE-01'))
})

test('unrelated web workspace never receives synced desktop data', async () => {
  const otherReg = await api(webServer.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: {
      workspaceName: 'Other Jewellers',
      ownerName: 'Other Owner',
      email: 'other@jewellers.test',
      password: 'OtherPassword123!',
    },
  })
  assert.equal(otherReg.status, 201)
  const otherCookie = extractCookie(otherReg)

  const otherProducts = (await (await api(webServer.baseUrl, '/api/products', { cookie: otherCookie })).json()).products
  assert.equal(otherProducts.length, 0)
})

test('data survives cloud server restart and restores cleanly onto a brand-new desktop device and browser', async () => {
  // Simulate a cloud server restart / redeploy with the same persistent data directory.
  await stopServer(webServer.child)
  webServer = await startServer({
    TIJORI_MODE: 'web',
    TIJORI_DATA_DIR: join(tempDir, 'web-data'),
    TIJORI_ALLOW_REGISTRATION: 'true',
    TIJORI_MIGRATIONS_DIR: join(root, 'prisma', 'migrations'),
  })

  // Brand-new browser login (no prior cookies/cache) gets all previously synced records.
  const freshWebLogin = await api(webServer.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'owner@royal.test', password: 'RoyalPassword123!' },
  })
  assert.equal(freshWebLogin.status, 200)
  const freshWebCookie = extractCookie(freshWebLogin)

  const webProducts = (await (await api(webServer.baseUrl, '/api/products', { cookie: freshWebCookie })).json()).products
  const webTransfers = (await (await api(webServer.baseUrl, '/api/stock-transfers', { cookie: freshWebCookie })).json()).transfers
  assert.ok(webProducts.some((p) => p.sku === 'DT-BANGLE-01'))
  assert.ok(webProducts.some((p) => p.sku === 'WEB-CHAIN-01'))
  assert.ok(webTransfers.some((t) => t.fromBranch === 'Vault' && t.toBranch === 'Showroom'))

  // Brand-new desktop PC with a completely empty SQLite database connects to the same account.
  const newPcDbPath = join(tempDir, 'new-pc-desktop.db')
  const { applyPrismaMigrationsToSqlite } = await import('../apps/api/dist/tenant-db.js')
  applyPrismaMigrationsToSqlite(newPcDbPath, join(root, 'prisma', 'migrations'))

  const newPc = await startServer({
    TIJORI_MODE: 'desktop',
    TIJORI_DATA_DIR: join(tempDir, 'new-pc-data'),
    DATABASE_URL: `file:${newPcDbPath.replace(/\\/g, '/')}`,
    TIJORI_MIGRATIONS_DIR: join(root, 'prisma', 'migrations'),
  })
  try {
    const connectNewPc = await api(newPc.baseUrl, '/api/desktop-sync/connect', {
      method: 'POST',
      body: {
        serverUrl: webServer.baseUrl,
        mode: 'login',
        email: 'owner@royal.test',
        password: 'RoyalPassword123!',
      },
    })
    assert.equal(connectNewPc.status, 200)

    const newPcProducts = (await (await api(newPc.baseUrl, '/api/products')).json()).products
    const newPcTransfers = (await (await api(newPc.baseUrl, '/api/stock-transfers')).json()).transfers
    assert.ok(newPcProducts.some((p) => p.sku === 'DT-BANGLE-01' && p.name === 'Desktop Synced Bangle'))
    assert.ok(newPcProducts.some((p) => p.sku === 'WEB-CHAIN-01' && p.name === 'Browser Added Gold Chain'))
    assert.ok(newPcTransfers.some((t) => t.fromBranch === 'Vault' && t.toBranch === 'Showroom' && t.quantity === 2))
  } finally {
    await stopServer(newPc.child)
  }
})
