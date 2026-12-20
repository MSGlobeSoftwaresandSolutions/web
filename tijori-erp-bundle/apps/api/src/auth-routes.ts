import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  AuthStore,
  AuthStoreError,
  RateLimiter,
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
  parseCookieHeader,
  type SessionContext,
} from './auth-store.js'
import { TenantDbManager, tenantContextStorage } from './tenant-db.js'
import { hasSyncChanges, mergeDatabaseSnapshot, exportDatabaseSnapshot, syncSnapshotSchema } from './sync-engine.js'
import type { SyncHub } from './sync-hub.js'
import type { DesktopSyncClient } from './desktop-sync.js'
import { registerDevAdminAndDemoRoutes } from './dev-admin-routes.js'

const syncExchangeSchema = z.object({
  clientId: z.string().trim().min(1).max(120).optional(),
  snapshot: syncSnapshotSchema,
})

const desktopConnectSchema = z.object({
  serverUrl: z.string().trim().min(1).max(300),
  mode: z.enum(['login', 'register']).default('login'),
  email: z.string().trim().email('Enter a valid email address.').max(160),
  password: z.string().min(1, 'Enter your password.').max(128),
  ownerName: z.string().trim().max(120).optional(),
  workspaceName: z.string().trim().max(120).optional(),
  autoSync: z.boolean().optional(),
})

const registerSchema = z.object({
  workspaceName: z.string().trim().min(2, 'Shop / business name must be at least 2 characters.').max(120),
  ownerName: z.string().trim().min(2, 'Your name must be at least 2 characters.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
})

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
  password: z.string().min(1, 'Enter your password.').max(128),
})

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.').max(128),
  newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
})

const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(2, 'Shop name must be at least 2 characters.').max(120),
})

const addUserSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  role: z.enum(['admin', 'staff']).default('staff'),
})

const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  role: z.enum(['admin', 'staff']).optional(),
  active: z.boolean().optional(),
  newPassword: z.string().min(8, 'Password must be at least 8 characters.').max(128).optional(),
}).refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update.')

function isSecureCookie(request: FastifyRequest): boolean {
  if (process.env.TIJORI_COOKIE_SECURE === 'true') return true
  if (process.env.TIJORI_COOKIE_SECURE === 'false') return false
  const forwardedProto = request.headers['x-forwarded-proto']
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0].trim() === 'https'
  }
  return request.protocol === 'https'
}

function extractSessionToken(request: FastifyRequest): string | null {
  const cookies = parseCookieHeader(request.headers.cookie)
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME]
  const authHeader = request.headers.authorization
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim()
    if (token) return token
  }
  return null
}

function isRegistrationAllowed(): boolean {
  return process.env.TIJORI_ALLOW_REGISTRATION === 'true'
}

function handleAuthError(error: unknown, reply: FastifyReply) {
  if (error instanceof z.ZodError) {
    return reply.code(400).send({
      ok: false,
      message: error.issues.map((issue) => issue.message).join(' '),
    })
  }
  if (error instanceof AuthStoreError) {
    return reply.code(error.statusCode).send({ ok: false, message: error.message })
  }
  throw error
}

function isAdminOrOwner(session: SessionContext): boolean {
  return session.user.role === 'owner' || session.user.role === 'admin'
}

function pathnameOf(url: string): string {
  const qIndex = url.indexOf('?')
  return qIndex === -1 ? url : url.slice(0, qIndex)
}

function isPublicApiPath(pathname: string): boolean {
  return (
    pathname === '/health' ||
    pathname === '/api/auth/me' ||
    pathname === '/api/auth/login' ||
    pathname === '/api/auth/register' ||
    pathname === '/api/auth/logout' ||
    pathname === '/api/auth/demo-request' ||
    pathname.startsWith('/api/dev-admin/')
  )
}

export function registerDesktopAuthStub(
  app: FastifyInstance,
  syncHub: SyncHub,
  desktopSync: DesktopSyncClient,
): void {
  app.get('/api/auth/me', async () => ({
    ok: true,
    mode: 'desktop',
    authenticated: true,
    allowRegistration: false,
    user: null,
    workspace: null,
  }))

  app.get('/api/sync/events', (request, reply) => {
    const query = (request.query ?? {}) as { clientId?: string }
    syncHub.subscribe('desktop', reply, typeof query.clientId === 'string' ? query.clientId : undefined)
  })

  app.get('/api/desktop-sync/status', async () => ({
    ok: true,
    ...desktopSync.getStatus(),
  }))

  app.post('/api/desktop-sync/connect', async (request, reply) => {
    try {
      const body = desktopConnectSchema.parse(request.body)
      const status = await desktopSync.connect(body)
      return { ok: true, ...status }
    } catch (error) {
      if (error instanceof z.ZodError) {
        return reply.code(400).send({ ok: false, message: error.issues.map((issue) => issue.message).join(' ') })
      }
      const message = error instanceof Error ? error.message : 'Unable to connect to the Tijori web server.'
      return reply.code(400).send({ ok: false, message })
    }
  })

  app.post('/api/desktop-sync/disconnect', async () => {
    const status = await desktopSync.disconnect()
    return { ok: true, ...status }
  })

  app.post('/api/desktop-sync/now', async () => {
    const status = await desktopSync.syncNow()
    return { ok: true, ...status }
  })

  app.patch('/api/desktop-sync/auto-sync', async (request, reply) => {
    const parsed = z.object({ autoSync: z.boolean() }).safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, message: 'Provide autoSync as true or false.' })
    }
    const status = desktopSync.setAutoSync(parsed.data.autoSync)
    return { ok: true, ...status }
  })

  // Any local mutation schedules a debounced two-way sync to the connected web server.
  app.addHook('onResponse', (request, reply, done) => {
    const method = request.method.toUpperCase()
    const pathname = pathnameOf(request.url)
    if (
      reply.statusCode >= 200 &&
      reply.statusCode < 300 &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
      pathname.startsWith('/api/') &&
      !pathname.startsWith('/api/desktop-sync/') &&
      !pathname.startsWith('/api/sync/') &&
      !pathname.startsWith('/api/quick-bill/quote')
    ) {
      desktopSync.scheduleSync()
    }
    done()
  })
}

export function registerWebAuthAndTenancy(
  app: FastifyInstance,
  authStore: AuthStore,
  tenantDb: TenantDbManager,
  syncHub: SyncHub,
): void {
  const loginLimiter = new RateLimiter(20, 15 * 60 * 1000)
  const registerLimiter = new RateLimiter(10, 60 * 60 * 1000)

  registerDevAdminAndDemoRoutes(app, authStore, tenantDb)

  app.get('/api/auth/me', async (request) => {
    const token = extractSessionToken(request)
    const session = token ? authStore.getSessionByToken(token) : null
    const allowRegistration = isRegistrationAllowed()
    const isFirstRun = authStore.workspaceCount() === 0
    const devAdminSetupRequired = authStore.devAdminCount() === 0
    const portalSettings = authStore.getPortalSettings()

    if (!session) {
      return {
        ok: true,
        mode: 'web',
        authenticated: false,
        allowRegistration,
        isFirstRun,
        devAdminSetupRequired,
        portalSettings,
        user: null,
        workspace: null,
      }
    }

    return {
      ok: true,
      mode: 'web',
      authenticated: true,
      allowRegistration,
      isFirstRun,
      devAdminSetupRequired,
      portalSettings,
      user: session.user,
      workspace: session.workspace,
    }
  })

  app.post('/api/auth/register', async (request, reply) => {
    try {
      if (!isRegistrationAllowed()) {
        return reply.code(403).send({
          ok: false,
          message: 'Self-registration is closed. Please use "Try a Demo" so our team can verify and activate your account.',
        })
      }

      if (!registerLimiter.check(`register:${request.ip}`)) {
        return reply.code(429).send({
          ok: false,
          message: 'Too many signup attempts. Please wait a while and try again.',
        })
      }

      const body = registerSchema.parse(request.body)
      const { workspace, user } = await authStore.createWorkspaceWithOwner(body)
      await tenantDb.initializeWorkspaceDb(workspace.id)

      const { token } = authStore.createSession(user.id, workspace.id)
      const isDesktopClient = request.headers['x-tijori-client'] === 'desktop'
      reply.header('Set-Cookie', buildSessionCookie(token, isSecureCookie(request)))

      return reply.code(201).send({
        ok: true,
        mode: 'web',
        authenticated: true,
        user,
        workspace,
        ...(isDesktopClient ? { token } : {}),
      })
    } catch (error) {
      return handleAuthError(error, reply)
    }
  })

  app.post('/api/auth/login', async (request, reply) => {
    try {
      if (!loginLimiter.check(`login:${request.ip}`)) {
        return reply.code(429).send({
          ok: false,
          message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
        })
      }

      const body = loginSchema.parse(request.body)
      const result = await authStore.authenticate(body.email, body.password)
      if (!result) {
        return reply.code(401).send({
          ok: false,
          message: 'Invalid email address or password.',
        })
      }

      const { token } = authStore.createSession(result.user.id, result.workspace.id)
      const isDesktopClient = request.headers['x-tijori-client'] === 'desktop'
      reply.header('Set-Cookie', buildSessionCookie(token, isSecureCookie(request)))

      return {
        ok: true,
        mode: 'web',
        authenticated: true,
        user: result.user,
        workspace: result.workspace,
        ...(isDesktopClient ? { token } : {}),
      }
    } catch (error) {
      return handleAuthError(error, reply)
    }
  })

  app.post('/api/auth/logout', async (request, reply) => {
    const token = extractSessionToken(request)
    if (token) authStore.deleteSessionByToken(token)
    reply.header('Set-Cookie', buildClearSessionCookie(isSecureCookie(request)))
    return { ok: true }
  })

  const getActiveSession = (reply: FastifyReply): SessionContext | null => {
    const ctx = tenantContextStorage.getStore()
    if (!ctx?.session) {
      reply.code(401).send({ ok: false, message: 'Please sign in to continue.' })
      return null
    }
    return ctx.session
  }

  app.post('/api/auth/change-password', async (request, reply) => {
    try {
      const session = getActiveSession(reply)
      if (!session) return
      const body = changePasswordSchema.parse(request.body)
      await authStore.changeOwnPassword(session.user.id, body.currentPassword, body.newPassword)
      return { ok: true, message: 'Password updated successfully.' }
    } catch (error) {
      return handleAuthError(error, reply)
    }
  })

  app.get('/api/workspace', async (_request, reply) => {
    const session = getActiveSession(reply)
    if (!session) return
    const workspace = authStore.getWorkspace(session.workspace.id) ?? session.workspace
    const canManage = isAdminOrOwner(session)
    return {
      ok: true,
      workspace,
      canManage,
      users: canManage ? authStore.listWorkspaceUsers(session.workspace.id) : [],
    }
  })

  app.patch('/api/workspace', async (request, reply) => {
    try {
      const session = getActiveSession(reply)
      if (!session) return
      if (!isAdminOrOwner(session)) {
        return reply.code(403).send({ ok: false, message: 'Only workspace owners or admins can update shop settings.' })
      }
      const body = updateWorkspaceSchema.parse(request.body)
      const workspace = authStore.updateWorkspaceName(session.workspace.id, body.name)
      return { ok: true, workspace }
    } catch (error) {
      return handleAuthError(error, reply)
    }
  })

  app.post('/api/workspace/users', async (request, reply) => {
    try {
      const session = getActiveSession(reply)
      if (!session) return
      if (!isAdminOrOwner(session)) {
        return reply.code(403).send({ ok: false, message: 'Only workspace owners or admins can add team members.' })
      }
      const body = addUserSchema.parse(request.body)
      const user = await authStore.addWorkspaceUser({
        workspaceId: session.workspace.id,
        name: body.name,
        email: body.email,
        password: body.password,
        role: body.role,
      })
      return reply.code(201).send({ ok: true, user })
    } catch (error) {
      return handleAuthError(error, reply)
    }
  })

  app.patch('/api/workspace/users/:id', async (request, reply) => {
    try {
      const session = getActiveSession(reply)
      if (!session) return
      if (!isAdminOrOwner(session)) {
        return reply.code(403).send({ ok: false, message: 'Only workspace owners or admins can manage team members.' })
      }
      const { id } = request.params as { id: string }
      const body = updateUserSchema.parse(request.body)
      const user = await authStore.updateWorkspaceUser({
        workspaceId: session.workspace.id,
        targetUserId: id,
        actorUserId: session.user.id,
        name: body.name,
        role: body.role,
        active: body.active,
        newPassword: body.newPassword,
      })
      return { ok: true, user }
    } catch (error) {
      return handleAuthError(error, reply)
    }
  })

  app.get('/api/workspace/backup', async (_request, reply) => {
    const session = getActiveSession(reply)
    if (!session) return
    if (!isAdminOrOwner(session)) {
      return reply.code(403).send({ ok: false, message: 'Only workspace owners or admins can download backups.' })
    }
    const { buffer, fileName } = await tenantDb.createBackupSnapshot(session.workspace.id)
    const safeSlug = session.workspace.slug.replace(/[^a-z0-9-]/g, '') || 'workspace'
    return reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="${safeSlug}-${fileName}"`)
      .header('Cache-Control', 'no-store')
      .send(buffer)
  })

  app.get('/api/sync/status', async (_request, reply) => {
    const session = getActiveSession(reply)
    if (!session) return
    return {
      ok: true,
      workspaceId: session.workspace.id,
      version: syncHub.getVersion(session.workspace.id),
      serverTime: new Date().toISOString(),
    }
  })

  app.get('/api/sync/events', (request, reply) => {
    const session = getActiveSession(reply)
    if (!session) return
    const query = (request.query ?? {}) as { clientId?: string }
    syncHub.subscribe(
      session.workspace.id,
      reply,
      typeof query.clientId === 'string' && query.clientId.length > 0 ? query.clientId : undefined,
    )
  })

  app.post(
    '/api/sync/exchange',
    { bodyLimit: 50 * 1024 * 1024 },
    async (request, reply) => {
      try {
        const session = getActiveSession(reply)
        if (!session) return
        const body = syncExchangeSchema.parse(request.body)
        const dbPath = tenantDb.getWorkspaceDbPath(session.workspace.id)
        const stats = mergeDatabaseSnapshot(dbPath, body.snapshot)
        const snapshot = exportDatabaseSnapshot(dbPath)

        let version = syncHub.getVersion(session.workspace.id)
        if (hasSyncChanges(stats)) {
          version = syncHub.notifyChange(session.workspace.id, 'desktop', {
            path: '/api/sync/exchange',
            originClientId: body.clientId,
          })
        }

        return {
          ok: true,
          workspaceId: session.workspace.id,
          version,
          stats,
          snapshot,
          serverTime: new Date().toISOString(),
        }
      } catch (error) {
        return handleAuthError(error, reply)
      }
    },
  )

  // Broadcast live data-changed events to browsers and connected desktop apps after any mutation.
  app.addHook('onResponse', (request, reply, done) => {
    const method = request.method.toUpperCase()
    const pathname = pathnameOf(request.url)
    if (
      reply.statusCode >= 200 &&
      reply.statusCode < 300 &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
      pathname.startsWith('/api/') &&
      !pathname.startsWith('/api/auth/') &&
      !pathname.startsWith('/api/sync/') &&
      !pathname.startsWith('/api/quick-bill/quote')
    ) {
      const token = extractSessionToken(request)
      const session = token ? authStore.getSessionByToken(token) : null
      if (session) {
        syncHub.notifyChange(session.workspace.id, 'web', { path: pathname })
      }
    }
    done()
  })

  // Gate every non-public /api/* route behind session auth and scope Prisma via AsyncLocalStorage.
  app.addHook('onRequest', (request, reply, done) => {
    const pathname = pathnameOf(request.url)
    if (!pathname.startsWith('/api/') || isPublicApiPath(pathname)) {
      done()
      return
    }

    const token = extractSessionToken(request)
    const session = token ? authStore.getSessionByToken(token) : null
    if (!session) {
      reply.code(401).send({ ok: false, message: 'Please sign in to continue.' })
      return
    }

    tenantDb
      .acquire(session.workspace.id)
      .then(({ client, release }) => {
        reply.raw.once('finish', release)
        reply.raw.once('close', release)
        tenantContextStorage.run(
          {
            prisma: client,
            workspaceId: session.workspace.id,
            session,
          },
          () => done(),
        )
      })
      .catch((error) => {
        request.log.error({ err: error }, 'Failed to open workspace database')
        if (!reply.sent) {
          reply.code(500).send({ ok: false, message: 'Unable to open workspace database. Please try again.' })
        }
      })
  })
}
