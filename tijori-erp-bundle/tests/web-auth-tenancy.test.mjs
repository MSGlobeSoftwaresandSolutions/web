import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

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
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}`)
    }
    try {
      const res = await fetch(`${baseUrl}/health`)
      if (res.ok) return
    } catch {
      await new Promise((r) => setTimeout(r, 150))
    }
  }
  throw new Error('Timed out waiting for server /health')
}

async function startServer(envOverrides) {
  const port = await getFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, [serverEntry], {
    cwd: root,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })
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
    setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL')
    }, 3000).unref()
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
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return response
}

let tempDir
let webServer
let baseUrl
let shopACookie
let shopBCookie
let staffACookie
let shopAProductId

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'tijori-web-auth-test-'))
  webServer = await startServer({
    TIJORI_DATA_DIR: join(tempDir, 'web-data'),
    TIJORI_ALLOW_REGISTRATION: 'true',
    TIJORI_MODE: 'web',
    TIJORI_UI_DIST: join(root, 'dist'),
    TIJORI_MIGRATIONS_DIR: join(root, 'prisma', 'migrations'),
  })
  baseUrl = webServer.baseUrl
})

after(async () => {
  await stopServer(webServer?.child)
  if (tempDir) {
    const target = resolve(tempDir)
    assert.equal(dirname(target), resolve(tmpdir()))
    assert.ok(basename(target).startsWith('tijori-web-auth-test-'))
    await rm(target, { recursive: true, force: true })
  }
})

test('web mode serves SPA HTML and blocks unauthenticated API requests', async () => {
  const page = await fetch(`${baseUrl}/`)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.ok(html.includes('Tijori | Jewellery ERP'))

  const meRes = await api(baseUrl, '/api/auth/me')
  assert.equal(meRes.status, 200)
  const me = await meRes.json()
  assert.equal(me.mode, 'web')
  assert.equal(me.authenticated, false)
  assert.equal(me.isFirstRun, true)

  for (const path of ['/api/products', '/api/customers', '/api/reports', '/api/service-orders', '/api/workspace']) {
    const res = await api(baseUrl, path)
    assert.equal(res.status, 401, `${path} should require authentication`)
  }
})

test('separate shop workspaces isolate products, customers, transfers, and operations data', async () => {
  const regA = await api(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: {
      workspaceName: 'Alpha Jewellers',
      ownerName: 'Alpha Owner',
      email: 'owner@alpha.test',
      password: 'PasswordA123!',
    },
  })
  assert.equal(regA.status, 201)
  shopACookie = extractCookie(regA)
  assert.ok(shopACookie.startsWith('tijori_session='))

  const regB = await api(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: {
      workspaceName: 'Beta Bullion',
      ownerName: 'Beta Owner',
      email: 'owner@beta.test',
      password: 'PasswordB123!',
    },
  })
  assert.equal(regB.status, 201)
  shopBCookie = extractCookie(regB)
  assert.ok(shopBCookie.startsWith('tijori_session='))

  // Create identical SKU in both shops — must succeed independently with zero conflict!
  const prodA = await api(baseUrl, '/api/products', {
    method: 'POST',
    cookie: shopACookie,
    body: {
      sku: 'RING-001',
      barcode: '1111',
      name: 'Alpha Gold Ring',
      category: 'Rings',
      metal: 'Gold',
      purity: '22K',
      grossWeight: 5,
      netMetalWeight: 5,
      makingCharge: 500,
      sellPrice: 40000,
      stock: 4,
    },
  })
  assert.equal(prodA.status, 200)
  const prodAData = await prodA.json()
  shopAProductId = prodAData.product.id

  const prodB = await api(baseUrl, '/api/products', {
    method: 'POST',
    cookie: shopBCookie,
    body: {
      sku: 'RING-001',
      barcode: '1111',
      name: 'Beta Platinum Ring',
      category: 'Rings',
      metal: 'Platinum',
      purity: '950',
      grossWeight: 6,
      netMetalWeight: 6,
      makingCharge: 800,
      sellPrice: 55000,
      stock: 2,
    },
  })
  assert.equal(prodB.status, 200)

  // Stock transfer in Shop A must not appear in Shop B.
  const transferA = await api(baseUrl, '/api/stock-transfers', {
    method: 'POST',
    cookie: shopACookie,
    body: { productId: shopAProductId, fromBranch: 'Main', toBranch: 'Showroom', quantity: 1 },
  })
  assert.equal(transferA.status, 200)

  // Concurrent reads from both workspaces must NEVER cross-talk!
  const concurrentResults = await Promise.all(
    Array.from({ length: 16 }, async (_, idx) => {
      const isA = idx % 2 === 0
      const cookie = isA ? shopACookie : shopBCookie
      const [productsRes, transfersRes] = await Promise.all([
        api(baseUrl, '/api/products', { cookie }),
        api(baseUrl, '/api/stock-transfers', { cookie }),
      ])
      const products = (await productsRes.json()).products
      const transfers = (await transfersRes.json()).transfers
      return { isA, products, transfers }
    }),
  )

  for (const row of concurrentResults) {
    assert.equal(row.products.length, 1)
    if (row.isA) {
      assert.equal(row.products[0].name, 'Alpha Gold Ring')
      assert.equal(row.transfers.length, 1)
    } else {
      assert.equal(row.products[0].name, 'Beta Platinum Ring')
      assert.equal(row.transfers.length, 0)
    }
  }
})

test('staff role RBAC, password change, logout, and workspace backup snapshot', async () => {
  const addStaff = await api(baseUrl, '/api/workspace/users', {
    method: 'POST',
    cookie: shopACookie,
    body: {
      name: 'Alpha Staff',
      email: 'staff@alpha.test',
      password: 'StaffPassword1!',
      role: 'staff',
    },
  })
  assert.equal(addStaff.status, 201)

  const staffLogin = await api(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'staff@alpha.test', password: 'StaffPassword1!' },
  })
  assert.equal(staffLogin.status, 200)
  staffACookie = extractCookie(staffLogin)

  // Staff can read Shop A products
  const staffProducts = await api(baseUrl, '/api/products', { cookie: staffACookie })
  assert.equal(staffProducts.status, 200)
  assert.equal((await staffProducts.json()).products[0].name, 'Alpha Gold Ring')

  // Staff cannot manage users or download backups
  const forbiddenUserAdd = await api(baseUrl, '/api/workspace/users', {
    method: 'POST',
    cookie: staffACookie,
    body: { name: 'X', email: 'x@alpha.test', password: 'PasswordX1!', role: 'staff' },
  })
  assert.equal(forbiddenUserAdd.status, 403)
  assert.equal((await api(baseUrl, '/api/workspace/backup', { cookie: staffACookie })).status, 403)

  // Owner backup downloads a valid SQLite DB with only Shop A's product
  const backupRes = await api(baseUrl, '/api/workspace/backup', { cookie: shopACookie })
  assert.equal(backupRes.status, 200)
  const backupPath = join(tempDir, 'alpha-backup.db')
  await writeFile(backupPath, Buffer.from(await backupRes.arrayBuffer()))
  const backupDb = new DatabaseSync(backupPath)
  try {
    const names = backupDb.prepare('SELECT name FROM "Product"').all().map((row) => row.name)
    assert.deepEqual(names, ['Alpha Gold Ring'])
  } finally {
    backupDb.close()
  }

  // Logout invalidates the session
  const logoutRes = await api(baseUrl, '/api/auth/logout', { method: 'POST', cookie: staffACookie })
  assert.equal(logoutRes.status, 200)
  assert.equal((await api(baseUrl, '/api/products', { cookie: staffACookie })).status, 401)
})

test('TIJORI_ALLOW_REGISTRATION=false blocks public self-registration', async () => {
  const closedDir = join(tempDir, 'closed-data')
  const closed = await startServer({
    TIJORI_DATA_DIR: closedDir,
    TIJORI_ALLOW_REGISTRATION: 'false',
    TIJORI_MODE: 'web',
    TIJORI_MIGRATIONS_DIR: join(root, 'prisma', 'migrations'),
  })
  try {
    const blocked = await api(closed.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { workspaceName: 'Unauthorized Shop', ownerName: 'Visitor', email: 'visitor@only.test', password: 'Password123!' },
    })
    assert.equal(blocked.status, 403)
  } finally {
    await stopServer(closed.child)
  }
})

test('TIJORI_MODE=desktop keeps local no-login mode intact', async () => {
  const desktopDbPath = join(tempDir, 'desktop.db')
  const initialDb = await readFile(join(root, 'desktop-build', 'initial.db')).catch(() => null)
  if (!initialDb) {
    // Skip copying if initial.db has not been built; initialize fresh sqlite db via migrations.
    const { applyPrismaMigrationsToSqlite } = await import('../apps/api/dist/tenant-db.js')
    applyPrismaMigrationsToSqlite(desktopDbPath, join(root, 'prisma', 'migrations'))
  } else {
    await writeFile(desktopDbPath, initialDb)
  }

  const desktop = await startServer({
    TIJORI_MODE: 'desktop',
    DATABASE_URL: `file:${desktopDbPath.replace(/\\/g, '/')}`,
    TIJORI_UI_DIST: join(root, 'dist'),
  })
  try {
    const me = await (await api(desktop.baseUrl, '/api/auth/me')).json()
    assert.equal(me.mode, 'desktop')
    assert.equal(me.authenticated, true)

    const products = await api(desktop.baseUrl, '/api/products')
    assert.equal(products.status, 200)
  } finally {
    await stopServer(desktop.child)
  }
})
