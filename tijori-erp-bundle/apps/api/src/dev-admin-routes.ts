import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  AuthStore,
  AuthStoreError,
  DEV_SESSION_COOKIE_NAME,
  RateLimiter,
  buildClearDevSessionCookie,
  buildDevSessionCookie,
  parseCookieHeader,
  type DevSessionContext,
} from './auth-store.js'
import type { TenantDbManager } from './tenant-db.js'

const demoRequestSchema = z.object({
  workspaceName: z.string().trim().min(2, 'Enter your shop or business name.').max(120),
  fullName: z.string().trim().min(2, 'Enter your full name.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(160),
  phone: z.string().trim().min(7, 'Enter a valid phone number.').max(30),
  message: z.string().trim().max(1000).optional(),
})

const devAdminSetupSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(160),
  phone: z.string().trim().max(30).optional(),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
})

const devAdminLoginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
  password: z.string().min(1, 'Enter your password.').max(128),
})

const createCustomerSchema = z.object({
  mode: z.enum(['new_workspace', 'existing_workspace']).default('new_workspace'),
  workspaceName: z.string().trim().min(2).max(120).optional(),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(2, 'Enter the user full name.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(160),
  phone: z.string().trim().min(7, 'Enter a valid phone number.').max(30),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  role: z.enum(['owner', 'admin', 'staff']).optional(),
  demoRequestId: z.string().trim().min(1).max(120).optional(),
})

const updateCustomerSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(160).optional(),
  phone: z.string().trim().max(30).optional(),
  role: z.enum(['owner', 'admin', 'staff']).optional(),
  active: z.boolean().optional(),
  newPassword: z.string().min(8, 'Password must be at least 8 characters.').max(128).optional(),
}).refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update.')

const updateDemoRequestSchema = z.object({
  status: z.enum(['new', 'contacted', 'approved', 'dismissed']).optional(),
  notes: z.string().trim().max(1000).optional(),
}).refine((body) => Object.keys(body).length > 0, 'Provide status or notes to update.')

const createDevStaffSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().max(30).optional(),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
})

const updateDevStaffSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(30).optional(),
  active: z.boolean().optional(),
  newPassword: z.string().min(8, 'Password must be at least 8 characters.').max(128).optional(),
}).refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update.')

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
})

const portalSettingsSchema = z.object({
  contactEmail: z.string().trim().max(160).optional(),
  contactPhone: z.string().trim().max(40).optional(),
  contactWhatsApp: z.string().trim().max(40).optional(),
  demoNote: z.string().trim().max(500).optional(),
})

function isSecureCookie(request: FastifyRequest): boolean {
  if (process.env.TIJORI_COOKIE_SECURE === 'true') return true
  if (process.env.TIJORI_COOKIE_SECURE === 'false') return false
  const forwardedProto = request.headers['x-forwarded-proto']
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0].trim() === 'https'
  }
  return request.protocol === 'https'
}

function extractDevToken(request: FastifyRequest): string | null {
  const cookies = parseCookieHeader(request.headers.cookie)
  return cookies[DEV_SESSION_COOKIE_NAME] || null
}

function handleError(error: unknown, reply: FastifyReply) {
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

export function registerDevAdminAndDemoRoutes(
  app: FastifyInstance,
  authStore: AuthStore,
  tenantDb: TenantDbManager,
): void {
  const demoLimiter = new RateLimiter(10, 60 * 60 * 1000)
  const devLoginLimiter = new RateLimiter(15, 15 * 60 * 1000)

  const requireDevAdmin = (request: FastifyRequest, reply: FastifyReply): DevSessionContext | null => {
    const token = extractDevToken(request)
    const session = token ? authStore.getDevSessionByToken(token) : null
    if (!session) {
      reply.code(401).send({ ok: false, message: 'Developer admin sign-in required.' })
      return null
    }
    return session
  }

  // Public demo request form submission (for new unverified visitors).
  app.post('/api/auth/demo-request', async (request, reply) => {
    try {
      if (!demoLimiter.check(`demo:${request.ip}`)) {
        return reply.code(429).send({
          ok: false,
          message: 'Too many demo requests submitted from this connection. Please try again later.',
        })
      }
      const body = demoRequestSchema.parse(request.body)
      const record = authStore.createDemoRequest(body)
      return reply.code(201).send({
        ok: true,
        request: {
          id: record.id,
          workspaceName: record.workspaceName,
          fullName: record.fullName,
          status: record.status,
          createdAt: record.createdAt,
        },
        message: 'Thank you! Your demo request has been sent to our team. We will contact you shortly to verify and activate your account.',
      })
    } catch (error) {
      return handleError(error, reply)
    }
  })

  // Check developer admin session state.
  app.get('/api/dev-admin/me', async (request) => {
    const token = extractDevToken(request)
    const session = token ? authStore.getDevSessionByToken(token) : null
    const setupRequired = authStore.devAdminCount() === 0
    return {
      ok: true,
      authenticated: Boolean(session),
      setupRequired,
      admin: session?.admin ?? null,
    }
  })

  // First-run primary developer admin setup (blocked permanently once any dev admin exists).
  app.post('/api/dev-admin/setup', async (request, reply) => {
    try {
      if (authStore.devAdminCount() > 0) {
        return reply.code(403).send({
          ok: false,
          message: 'Developer admin is already configured. Please sign in instead.',
        })
      }
      const body = devAdminSetupSchema.parse(request.body)
      const admin = await authStore.createDevAdmin({
        name: body.name,
        email: body.email,
        phone: body.phone,
        password: body.password,
        role: 'dev_owner',
      })
      const { token } = authStore.createDevSession(admin.id)
      reply.header('Set-Cookie', buildDevSessionCookie(token, isSecureCookie(request)))
      return reply.code(201).send({ ok: true, authenticated: true, admin })
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.post('/api/dev-admin/login', async (request, reply) => {
    try {
      if (!devLoginLimiter.check(`devlogin:${request.ip}`)) {
        return reply.code(429).send({
          ok: false,
          message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
        })
      }
      const body = devAdminLoginSchema.parse(request.body)
      const admin = await authStore.authenticateDevAdmin(body.email, body.password)
      if (!admin) {
        return reply.code(401).send({ ok: false, message: 'Invalid developer email or password.' })
      }
      const { token } = authStore.createDevSession(admin.id)
      reply.header('Set-Cookie', buildDevSessionCookie(token, isSecureCookie(request)))
      return { ok: true, authenticated: true, admin }
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.post('/api/dev-admin/logout', async (request, reply) => {
    const token = extractDevToken(request)
    if (token) authStore.deleteDevSessionByToken(token)
    reply.header('Set-Cookie', buildClearDevSessionCookie(isSecureCookie(request)))
    return { ok: true }
  })

  app.post('/api/dev-admin/change-password', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      const body = changePasswordSchema.parse(request.body)
      await authStore.changeDevAdminPassword(session.admin.id, body.currentPassword, body.newPassword)
      return { ok: true, message: 'Developer password updated successfully.' }
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.get('/api/dev-admin/overview', async (request, reply) => {
    const session = requireDevAdmin(request, reply)
    if (!session) return
    const workspaces = authStore.listAllWorkspaces()
    const users = authStore.listAllUsersWithWorkspace()
    const demoRequests = authStore.listDemoRequests()
    const devAdmins = session.admin.role === 'dev_owner' ? authStore.listDevAdmins() : [session.admin]
    const settings = authStore.getPortalSettings()

    return {
      ok: true,
      stats: {
        totalWorkspaces: workspaces.length,
        totalUsers: users.length,
        activeUsers: users.filter((u) => u.active).length,
        pendingDemoRequests: demoRequests.filter((r) => r.status === 'new').length,
      },
      workspaces,
      users,
      demoRequests,
      devAdmins,
      settings,
    }
  })

  app.post('/api/dev-admin/accounts', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      const body = createCustomerSchema.parse(request.body)

      let createdWorkspaceId: string
      let createdUser
      let workspace

      if (body.mode === 'existing_workspace') {
        if (!body.workspaceId) {
          return reply.code(400).send({ ok: false, message: 'Select an existing shop workspace.' })
        }
        workspace = authStore.getWorkspace(body.workspaceId)
        if (!workspace) {
          return reply.code(404).send({ ok: false, message: 'Selected shop workspace not found.' })
        }
        const role = body.role === 'admin' ? 'admin' : 'staff'
        createdUser = await authStore.addWorkspaceUser({
          workspaceId: workspace.id,
          name: body.name,
          email: body.email,
          phone: body.phone,
          password: body.password,
          role,
        })
        createdWorkspaceId = workspace.id
      } else {
        if (!body.workspaceName || body.workspaceName.trim().length < 2) {
          return reply.code(400).send({ ok: false, message: 'Enter a shop / business name (min 2 characters).' })
        }
        const created = await authStore.createWorkspaceWithOwner({
          workspaceName: body.workspaceName,
          ownerName: body.name,
          email: body.email,
          phone: body.phone,
          password: body.password,
        })
        await tenantDb.initializeWorkspaceDb(created.workspace.id)
        workspace = created.workspace
        createdUser = created.user
        createdWorkspaceId = created.workspace.id
      }

      if (body.demoRequestId) {
        authStore.updateDemoRequest({
          id: body.demoRequestId,
          status: 'approved',
          createdWorkspaceId,
          createdUserId: createdUser.id,
        })
      }

      return reply.code(201).send({
        ok: true,
        workspace,
        user: {
          ...createdUser,
          workspaceName: workspace.name,
          workspaceSlug: workspace.slug,
        },
        message: `Active account created for ${createdUser.email}. They can now sign in immediately.`,
      })
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.patch('/api/dev-admin/accounts/:id', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      const { id } = request.params as { id: string }
      const body = updateCustomerSchema.parse(request.body)
      const user = await authStore.devUpdateCustomerUser({
        userId: id,
        name: body.name,
        email: body.email,
        phone: body.phone,
        role: body.role,
        active: body.active,
        newPassword: body.newPassword,
      })
      return { ok: true, user }
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.delete('/api/dev-admin/accounts/:id', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      const { id } = request.params as { id: string }
      authStore.deleteCustomerUser(id)
      return { ok: true }
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.patch('/api/dev-admin/demo-requests/:id', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      const { id } = request.params as { id: string }
      const body = updateDemoRequestSchema.parse(request.body)
      const record = authStore.updateDemoRequest({ id, status: body.status, notes: body.notes })
      return { ok: true, demoRequest: record }
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.delete('/api/dev-admin/demo-requests/:id', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      const { id } = request.params as { id: string }
      authStore.deleteDemoRequest(id)
      return { ok: true }
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.post('/api/dev-admin/staff', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      if (session.admin.role !== 'dev_owner') {
        return reply.code(403).send({ ok: false, message: 'Only the primary developer owner can add dev staff accounts.' })
      }
      const body = createDevStaffSchema.parse(request.body)
      const staff = await authStore.createDevAdmin({
        name: body.name,
        email: body.email,
        phone: body.phone,
        password: body.password,
        role: 'dev_staff',
      })
      return reply.code(201).send({ ok: true, staff })
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.patch('/api/dev-admin/staff/:id', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      if (session.admin.role !== 'dev_owner') {
        return reply.code(403).send({ ok: false, message: 'Only the primary developer owner can manage dev staff accounts.' })
      }
      const { id } = request.params as { id: string }
      const body = updateDevStaffSchema.parse(request.body)
      const staff = await authStore.updateDevAdmin({
        targetId: id,
        actorId: session.admin.id,
        name: body.name,
        phone: body.phone,
        active: body.active,
        newPassword: body.newPassword,
      })
      return { ok: true, staff }
    } catch (error) {
      return handleError(error, reply)
    }
  })

  app.patch('/api/dev-admin/settings', async (request, reply) => {
    try {
      const session = requireDevAdmin(request, reply)
      if (!session) return
      const body = portalSettingsSchema.parse(request.body)
      const settings = authStore.updatePortalSettings(body)
      return { ok: true, settings }
    } catch (error) {
      return handleError(error, reply)
    }
  })
}
