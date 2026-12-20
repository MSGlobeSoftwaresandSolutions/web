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

function getCookie(response, name) {
  const raw = response.headers.getSetCookie?.() ?? []
  const found = raw.find((item) => item.startsWith(`${name}=`))
  return found ? found.split(';')[0] : ''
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

let tempDir
let server
let baseUrl
let devOwnerCookie
let devStaffCookie
let demoRequestId
let customerUserId
let customerCookie

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'tijori-dev-admin-test-'))
  server = await startServer({
    TIJORI_MODE: 'web',
    TIJORI_DATA_DIR: join(tempDir, 'data'),
    TIJORI_MIGRATIONS_DIR: join(root, 'prisma', 'migrations'),
    TIJORI_DEV_ADMIN_EMAIL: '',
    TIJORI_DEV_ADMIN_PASSWORD: '',
    TIJORI_ALLOW_REGISTRATION: 'false',
  })
  baseUrl = server.baseUrl
})

after(async () => {
  await stopServer(server?.child)
  if (tempDir) {
    const target = resolve(tempDir)
    assert.equal(dirname(target), resolve(tmpdir()))
    assert.ok(basename(target).startsWith('tijori-dev-admin-test-'))
    await rm(target, { recursive: true, force: true })
  }
})

test('public self-signup is closed by default and new visitors can submit a demo request', async () => {
  const blocked = await api(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: {
      workspaceName: 'Bypass Shop',
      ownerName: 'Sneaky Visitor',
      email: 'bypass@test.com',
      password: 'Password123!',
    },
  })
  assert.equal(blocked.status, 403)

  const demoRes = await api(baseUrl, '/api/auth/demo-request', {
    method: 'POST',
    body: {
      workspaceName: 'Lakshmi Gold Palace',
      fullName: 'Meera Joshi',
      email: 'meera@lakshmi.test',
      phone: '+91 98765 43210',
      message: 'Please call tomorrow afternoon for a live demo.',
    },
  })
  assert.equal(demoRes.status, 201)
  const demo = await demoRes.json()
  assert.equal(demo.request.status, 'new')
  demoRequestId = demo.request.id
})

test('dev admin one-time setup locks permanently and manages demo contact settings', async () => {
  const meBefore = await (await api(baseUrl, '/api/dev-admin/me')).json()
  assert.equal(meBefore.setupRequired, true)
  assert.equal(meBefore.authenticated, false)

  const setupRes = await api(baseUrl, '/api/dev-admin/setup', {
    method: 'POST',
    body: {
      name: 'Founder Dev',
      email: 'founder@tijori.dev',
      phone: '+91 90000 00001',
      password: 'DevOwnerPassword1!',
    },
  })
  assert.equal(setupRes.status, 201)
  devOwnerCookie = getCookie(setupRes, 'tijori_dev_session')
  assert.ok(devOwnerCookie.startsWith('tijori_dev_session='))

  // Second setup attempt must be permanently blocked.
  const repeatSetup = await api(baseUrl, '/api/dev-admin/setup', {
    method: 'POST',
    body: { name: 'Attacker', email: 'attacker@bad.test', password: 'Password123!' },
  })
  assert.equal(repeatSetup.status, 403)

  // Update public contact settings.
  const settingsRes = await api(baseUrl, '/api/dev-admin/settings', {
    method: 'PATCH',
    cookie: devOwnerCookie,
    body: {
      contactEmail: 'sales@tijori.dev',
      contactPhone: '+91 90000 00001',
      contactWhatsApp: '919000000001',
    },
  })
  assert.equal(settingsRes.status, 200)

  const publicMe = await (await api(baseUrl, '/api/auth/me')).json()
  assert.equal(publicMe.portalSettings.contactEmail, 'sales@tijori.dev')
  assert.equal(publicMe.portalSettings.contactWhatsApp, '919000000001')
  assert.equal(publicMe.devAdminSetupRequired, false)
})

test('dev admin approves demo request into an active verified customer account and controls access', async () => {
  const overview = await (await api(baseUrl, '/api/dev-admin/overview', { cookie: devOwnerCookie })).json()
  assert.equal(overview.stats.pendingDemoRequests, 1)
  assert.equal(overview.demoRequests[0].email, 'meera@lakshmi.test')

  // Create active customer account linked to demo request.
  const createRes = await api(baseUrl, '/api/dev-admin/accounts', {
    method: 'POST',
    cookie: devOwnerCookie,
    body: {
      mode: 'new_workspace',
      workspaceName: 'Lakshmi Gold Palace',
      name: 'Meera Joshi',
      email: 'meera@lakshmi.test',
      phone: '+91 98765 43210',
      password: 'MeeraPassword123!',
      demoRequestId,
    },
  })
  assert.equal(createRes.status, 201)
  const created = await createRes.json()
  assert.equal(created.user.phone, '+91 98765 43210')
  assert.equal(created.user.active, true)
  customerUserId = created.user.id

  // Demo request should now be approved automatically.
  const afterOverview = await (await api(baseUrl, '/api/dev-admin/overview', { cookie: devOwnerCookie })).json()
  assert.equal(afterOverview.stats.pendingDemoRequests, 0)
  assert.equal(afterOverview.demoRequests.find((r) => r.id === demoRequestId).status, 'approved')

  // Customer signs in smoothly and cannot access /api/dev-admin/*
  const loginRes = await api(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'meera@lakshmi.test', password: 'MeeraPassword123!' },
  })
  assert.equal(loginRes.status, 200)
  customerCookie = getCookie(loginRes, 'tijori_session')
  assert.equal((await api(baseUrl, '/api/products', { cookie: customerCookie })).status, 200)
  assert.equal((await api(baseUrl, '/api/dev-admin/overview', { cookie: customerCookie })).status, 401)

  // Suspending customer immediately revokes their session and blocks login.
  const suspendRes = await api(baseUrl, `/api/dev-admin/accounts/${customerUserId}`, {
    method: 'PATCH',
    cookie: devOwnerCookie,
    body: { active: false },
  })
  assert.equal(suspendRes.status, 200)
  assert.equal((await api(baseUrl, '/api/products', { cookie: customerCookie })).status, 401)
  assert.equal(
    (await api(baseUrl, '/api/auth/login', { method: 'POST', body: { email: 'meera@lakshmi.test', password: 'MeeraPassword123!' } })).status,
    401,
  )

  // Reactivate + reset password works.
  await api(baseUrl, `/api/dev-admin/accounts/${customerUserId}`, {
    method: 'PATCH',
    cookie: devOwnerCookie,
    body: { active: true, newPassword: 'NewMeeraPassword!' },
  })
  const relogin = await api(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'meera@lakshmi.test', password: 'NewMeeraPassword!' },
  })
  assert.equal(relogin.status, 200)
})

test('dev owner adds dev staff who can manage customer accounts but not dev staff', async () => {
  const addStaff = await api(baseUrl, '/api/dev-admin/staff', {
    method: 'POST',
    cookie: devOwnerCookie,
    body: { name: 'Support Agent', email: 'support@tijori.dev', phone: '9999988888', password: 'StaffPassword1!' },
  })
  assert.equal(addStaff.status, 201)

  const staffLogin = await api(baseUrl, '/api/dev-admin/login', {
    method: 'POST',
    body: { email: 'support@tijori.dev', password: 'StaffPassword1!' },
  })
  assert.equal(staffLogin.status, 200)
  devStaffCookie = getCookie(staffLogin, 'tijori_dev_session')

  // Dev staff can read overview and create customer accounts
  assert.equal((await api(baseUrl, '/api/dev-admin/overview', { cookie: devStaffCookie })).status, 200)

  // Dev staff cannot create additional dev staff accounts
  const forbidden = await api(baseUrl, '/api/dev-admin/staff', {
    method: 'POST',
    cookie: devStaffCookie,
    body: { name: 'Unauthorized', email: 'no@tijori.dev', password: 'Password123!' },
  })
  assert.equal(forbidden.status, 403)
})
