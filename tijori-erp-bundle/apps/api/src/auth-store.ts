import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)

export type UserRole = 'owner' | 'admin' | 'staff'
export type DevAdminRole = 'dev_owner' | 'dev_staff'
export type DemoRequestStatus = 'new' | 'contacted' | 'approved' | 'dismissed'

export type AuthUser = {
  id: string
  workspaceId: string
  name: string
  email: string
  phone: string
  role: UserRole
  active: boolean
  createdAt: string
}

export type CustomerUserWithWorkspace = AuthUser & {
  workspaceName: string
  workspaceSlug: string
}

export type DevAdmin = {
  id: string
  name: string
  email: string
  phone: string
  role: DevAdminRole
  active: boolean
  createdAt: string
}

export type DevSessionContext = {
  sessionId: string
  admin: DevAdmin
  expiresAt: string
}

export type DemoRequestRecord = {
  id: string
  workspaceName: string
  fullName: string
  email: string
  phone: string
  message: string
  status: DemoRequestStatus
  notes: string
  createdWorkspaceId: string | null
  createdUserId: string | null
  createdAt: string
  updatedAt: string
}

export type PortalSettings = {
  contactEmail: string
  contactPhone: string
  contactWhatsApp: string
  demoNote: string
}

export type WorkspaceRecord = {
  id: string
  name: string
  slug: string
  createdAt: string
}

export type WorkspaceSummary = WorkspaceRecord & {
  userCount: number
  activeUserCount: number
}

export type SessionContext = {
  sessionId: string
  user: AuthUser
  workspace: WorkspaceRecord
  expiresAt: string
}

export const SESSION_COOKIE_NAME = 'tijori_session'
export const DEV_SESSION_COOKIE_NAME = 'tijori_dev_session'
const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const SCRYPT_KEY_LENGTH = 64

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex')
  const derived = (await scrypt(password, salt, SCRYPT_KEY_LENGTH)) as Buffer
  return `scrypt$${salt}$${derived.toString('hex')}`
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, salt, hashHex] = parts
  if (!salt || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  if (expected.length === 0) return false
  const actual = (await scrypt(password, salt, expected.length)) as Buffer
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function slugifyWorkspaceName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return base || 'shop'
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {}
  if (!header) return cookies
  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=')
    if (eqIndex <= 0) continue
    const key = part.slice(0, eqIndex).trim()
    const rawValue = part.slice(eqIndex + 1).trim()
    if (!key) continue
    try {
      cookies[key] = decodeURIComponent(rawValue)
    } catch {
      cookies[key] = rawValue
    }
  }
  return cookies
}

function buildNamedCookie(name: string, token: string, secure: boolean, maxAgeSeconds = Math.floor(SESSION_DURATION_MS / 1000)): string {
  const parts = [
    `${name}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function buildSessionCookie(token: string, secure: boolean, maxAgeSeconds = Math.floor(SESSION_DURATION_MS / 1000)): string {
  return buildNamedCookie(SESSION_COOKIE_NAME, token, secure, maxAgeSeconds)
}

export function buildClearSessionCookie(secure: boolean): string {
  return buildNamedCookie(SESSION_COOKIE_NAME, '', secure, 0)
}

export function buildDevSessionCookie(token: string, secure: boolean, maxAgeSeconds = Math.floor(SESSION_DURATION_MS / 1000)): string {
  return buildNamedCookie(DEV_SESSION_COOKIE_NAME, token, secure, maxAgeSeconds)
}

export function buildClearDevSessionCookie(secure: boolean): string {
  return buildNamedCookie(DEV_SESSION_COOKIE_NAME, '', secure, 0)
}

export class AuthStoreError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message)
  }
}

type RawWorkspaceRow = {
  id: string
  name: string
  slug: string
  created_at: string
}

type RawUserRow = {
  id: string
  workspace_id: string
  name: string
  email: string
  phone?: string
  password_hash: string
  role: string
  active: number
  created_at: string
}

type RawDevAdminRow = {
  id: string
  name: string
  email: string
  phone: string
  password_hash: string
  role: string
  active: number
  created_at: string
}

type RawDemoRequestRow = {
  id: string
  workspace_name: string
  full_name: string
  email: string
  phone: string
  message: string
  status: string
  notes: string
  created_workspace_id: string | null
  created_user_id: string | null
  created_at: string
  updated_at: string
}

type RawSessionJoinRow = {
  session_id: string
  expires_at: string
  user_id: string
  user_name: string
  user_email: string
  user_phone?: string
  user_role: string
  user_active: number
  user_created_at: string
  workspace_id: string
  workspace_name: string
  workspace_slug: string
  workspace_created_at: string
}

const mapWorkspace = (row: RawWorkspaceRow): WorkspaceRecord => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  createdAt: row.created_at,
})

const mapUser = (row: RawUserRow): AuthUser => ({
  id: row.id,
  workspaceId: row.workspace_id,
  name: row.name,
  email: row.email,
  phone: row.phone ?? '',
  role: (row.role === 'owner' || row.role === 'admin' ? row.role : 'staff') as UserRole,
  active: row.active === 1,
  createdAt: row.created_at,
})

const mapDevAdmin = (row: RawDevAdminRow): DevAdmin => ({
  id: row.id,
  name: row.name,
  email: row.email,
  phone: row.phone ?? '',
  role: row.role === 'dev_owner' ? 'dev_owner' : 'dev_staff',
  active: row.active === 1,
  createdAt: row.created_at,
})

const mapDemoRequest = (row: RawDemoRequestRow): DemoRequestRecord => ({
  id: row.id,
  workspaceName: row.workspace_name,
  fullName: row.full_name,
  email: row.email,
  phone: row.phone,
  message: row.message,
  status: (['new', 'contacted', 'approved', 'dismissed'].includes(row.status) ? row.status : 'new') as DemoRequestStatus,
  notes: row.notes,
  createdWorkspaceId: row.created_workspace_id,
  createdUserId: row.created_user_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export class AuthStore {
  readonly dbPath: string
  private readonly db: DatabaseSync

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true })
    this.dbPath = join(dataDir, 'auth.db')
    this.db = new DatabaseSync(this.dbPath)
    this.initSchema()
  }

  private initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        phone TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_users_workspace_id ON users(workspace_id);

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

      CREATE TABLE IF NOT EXISTS dev_admins (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        phone TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dev_sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        dev_admin_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (dev_admin_id) REFERENCES dev_admins(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_dev_sessions_admin_id ON dev_sessions(dev_admin_id);
      CREATE INDEX IF NOT EXISTS idx_dev_sessions_expires_at ON dev_sessions(expires_at);

      CREATE TABLE IF NOT EXISTS demo_requests (
        id TEXT PRIMARY KEY,
        workspace_name TEXT NOT NULL,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'new',
        notes TEXT NOT NULL DEFAULT '',
        created_workspace_id TEXT,
        created_user_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_demo_requests_status_created ON demo_requests(status, created_at);

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
    // Additive upgrade for existing auth.db databases created before phone numbers were stored.
    const userColumns = this.db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>
    if (!userColumns.some((col) => col.name === 'phone')) {
      this.db.exec('ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT \'\'')
    }
    this.pruneExpiredSessions()
  }

  close() {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    } catch {
      // Best-effort checkpoint during shutdown.
    }
    this.db.close()
  }

  workspaceCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM workspaces').get() as { count: number } | undefined
    return Number(row?.count ?? 0)
  }

  pruneExpiredSessions() {
    const now = new Date().toISOString()
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now)
    this.db.prepare('DELETE FROM dev_sessions WHERE expires_at <= ?').run(now)
  }

  private generateUniqueSlug(name: string): string {
    const base = slugifyWorkspaceName(name)
    let candidate = base
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const existing = this.db.prepare('SELECT id FROM workspaces WHERE slug = ?').get(candidate) as { id: string } | undefined
      if (!existing) return candidate
      candidate = `${base}-${randomBytes(3).toString('hex')}`
    }
    return `${base}-${randomUUID().slice(0, 8)}`
  }

  async createWorkspaceWithOwner(input: {
    workspaceName: string
    ownerName: string
    email: string
    phone?: string
    password: string
  }): Promise<{ workspace: WorkspaceRecord; user: AuthUser }> {
    const email = normalizeEmail(input.email)
    const phone = (input.phone ?? '').trim()
    const existing = this.db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string } | undefined
    if (existing) {
      throw new AuthStoreError(409, 'An account with that email address already exists.')
    }

    const passwordHash = await hashPassword(input.password)
    const now = new Date().toISOString()
    const workspaceId = randomUUID()
    const userId = randomUUID()
    const slug = this.generateUniqueSlug(input.workspaceName)

    this.db.exec('BEGIN')
    try {
      this.db.prepare(
        'INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)',
      ).run(workspaceId, input.workspaceName.trim(), slug, now)

      this.db.prepare(
        'INSERT INTO users (id, workspace_id, name, email, phone, password_hash, role, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)',
      ).run(userId, workspaceId, input.ownerName.trim(), email, phone, passwordHash, 'owner', now)

      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('UNIQUE constraint failed: users.email')) {
        throw new AuthStoreError(409, 'An account with that email address already exists.')
      }
      throw error
    }

    return {
      workspace: { id: workspaceId, name: input.workspaceName.trim(), slug, createdAt: now },
      user: { id: userId, workspaceId, name: input.ownerName.trim(), email, phone, role: 'owner', active: true, createdAt: now },
    }
  }

  async authenticate(emailInput: string, password: string): Promise<{ user: AuthUser; workspace: WorkspaceRecord } | null> {
    const email = normalizeEmail(emailInput)
    const userRow = this.db.prepare('SELECT * FROM users WHERE email = ?').get(email) as RawUserRow | undefined
    if (!userRow || userRow.active !== 1) return null

    const valid = await verifyPassword(password, userRow.password_hash)
    if (!valid) return null

    const workspaceRow = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(userRow.workspace_id) as RawWorkspaceRow | undefined
    if (!workspaceRow) return null

    return {
      user: mapUser(userRow),
      workspace: mapWorkspace(workspaceRow),
    }
  }

  createSession(userId: string, workspaceId: string): { token: string; expiresAt: string } {
    const rawToken = randomBytes(32).toString('base64url')
    const tokenHash = hashToken(rawToken)
    const sessionId = randomUUID()
    const now = new Date()
    const expiresAt = new Date(now.getTime() + SESSION_DURATION_MS).toISOString()

    this.db.prepare(
      'INSERT INTO sessions (id, token_hash, user_id, workspace_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(sessionId, tokenHash, userId, workspaceId, expiresAt, now.toISOString())

    return { token: rawToken, expiresAt }
  }

  getSessionByToken(rawToken: string): SessionContext | null {
    if (!rawToken || rawToken.length < 16) return null
    const tokenHash = hashToken(rawToken)
    const row = this.db.prepare(`
      SELECT
        s.id AS session_id,
        s.expires_at AS expires_at,
        u.id AS user_id,
        u.name AS user_name,
        u.email AS user_email,
        u.phone AS user_phone,
        u.role AS user_role,
        u.active AS user_active,
        u.created_at AS user_created_at,
        w.id AS workspace_id,
        w.name AS workspace_name,
        w.slug AS workspace_slug,
        w.created_at AS workspace_created_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      JOIN workspaces w ON w.id = s.workspace_id
      WHERE s.token_hash = ?
    `).get(tokenHash) as RawSessionJoinRow | undefined

    if (!row) return null
    if (row.expires_at <= new Date().toISOString() || row.user_active !== 1) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id)
      return null
    }

    return {
      sessionId: row.session_id,
      expiresAt: row.expires_at,
      user: {
        id: row.user_id,
        workspaceId: row.workspace_id,
        name: row.user_name,
        email: row.user_email,
        phone: row.user_phone ?? '',
        role: (row.user_role === 'owner' || row.user_role === 'admin' ? row.user_role : 'staff') as UserRole,
        active: row.user_active === 1,
        createdAt: row.user_created_at,
      },
      workspace: {
        id: row.workspace_id,
        name: row.workspace_name,
        slug: row.workspace_slug,
        createdAt: row.workspace_created_at,
      },
    }
  }

  deleteSessionByToken(rawToken: string) {
    if (!rawToken) return
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken))
  }

  deleteSessionsForUser(userId: string) {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
  }

  getWorkspace(workspaceId: string): WorkspaceRecord | null {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(workspaceId) as RawWorkspaceRow | undefined
    return row ? mapWorkspace(row) : null
  }

  updateWorkspaceName(workspaceId: string, name: string): WorkspaceRecord {
    const trimmed = name.trim()
    this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(trimmed, workspaceId)
    const updated = this.getWorkspace(workspaceId)
    if (!updated) throw new AuthStoreError(404, 'Workspace not found.')
    return updated
  }

  listWorkspaceUsers(workspaceId: string): AuthUser[] {
    const rows = this.db.prepare(
      'SELECT * FROM users WHERE workspace_id = ? ORDER BY CASE role WHEN \'owner\' THEN 0 WHEN \'admin\' THEN 1 ELSE 2 END, created_at ASC',
    ).all(workspaceId) as unknown as RawUserRow[]
    return rows.map(mapUser)
  }

  async addWorkspaceUser(input: {
    workspaceId: string
    name: string
    email: string
    phone?: string
    password: string
    role: Exclude<UserRole, 'owner'>
  }): Promise<AuthUser> {
    const email = normalizeEmail(input.email)
    const phone = (input.phone ?? '').trim()
    const existing = this.db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string } | undefined
    if (existing) {
      throw new AuthStoreError(409, 'An account with that email address already exists.')
    }
    const passwordHash = await hashPassword(input.password)
    const userId = randomUUID()
    const now = new Date().toISOString()

    this.db.prepare(
      'INSERT INTO users (id, workspace_id, name, email, phone, password_hash, role, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)',
    ).run(userId, input.workspaceId, input.name.trim(), email, phone, passwordHash, input.role, now)

    return {
      id: userId,
      workspaceId: input.workspaceId,
      name: input.name.trim(),
      email,
      phone,
      role: input.role,
      active: true,
      createdAt: now,
    }
  }

  async updateWorkspaceUser(input: {
    workspaceId: string
    targetUserId: string
    actorUserId: string
    name?: string
    role?: Exclude<UserRole, 'owner'>
    active?: boolean
    newPassword?: string
  }): Promise<AuthUser> {
    const target = this.db.prepare(
      'SELECT * FROM users WHERE id = ? AND workspace_id = ?',
    ).get(input.targetUserId, input.workspaceId) as RawUserRow | undefined
    if (!target) {
      throw new AuthStoreError(404, 'Team member not found in this workspace.')
    }
    if (target.role === 'owner') {
      if (input.active === false) {
        throw new AuthStoreError(400, 'The workspace owner account cannot be deactivated.')
      }
      if (input.role !== undefined) {
        throw new AuthStoreError(400, 'The workspace owner role cannot be changed.')
      }
    }
    if (target.id === input.actorUserId && input.active === false) {
      throw new AuthStoreError(400, 'You cannot deactivate your own account.')
    }

    const nextName = input.name !== undefined ? input.name.trim() : target.name
    const nextRole = target.role === 'owner' ? 'owner' : (input.role ?? target.role)
    const nextActive = input.active !== undefined ? (input.active ? 1 : 0) : target.active

    if (input.newPassword) {
      const passwordHash = await hashPassword(input.newPassword)
      this.db.prepare(
        'UPDATE users SET name = ?, role = ?, active = ?, password_hash = ? WHERE id = ? AND workspace_id = ?',
      ).run(nextName, nextRole, nextActive, passwordHash, target.id, input.workspaceId)
      this.deleteSessionsForUser(target.id)
    } else {
      this.db.prepare(
        'UPDATE users SET name = ?, role = ?, active = ? WHERE id = ? AND workspace_id = ?',
      ).run(nextName, nextRole, nextActive, target.id, input.workspaceId)
    }

    if (nextActive === 0) {
      this.deleteSessionsForUser(target.id)
    }

    const updated = this.db.prepare(
      'SELECT * FROM users WHERE id = ? AND workspace_id = ?',
    ).get(target.id, input.workspaceId) as RawUserRow
    return mapUser(updated)
  }

  async changeOwnPassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as RawUserRow | undefined
    if (!row || row.active !== 1) {
      throw new AuthStoreError(404, 'Account not found.')
    }
    const valid = await verifyPassword(currentPassword, row.password_hash)
    if (!valid) {
      throw new AuthStoreError(401, 'Current password is incorrect.')
    }
    const nextHash = await hashPassword(newPassword)
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextHash, userId)
  }

  // ---------------- Developer Admin & Staff Management ----------------

  devAdminCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM dev_admins').get() as { count: number } | undefined
    return Number(row?.count ?? 0)
  }

  async seedDevAdminFromEnv(): Promise<void> {
    if (this.devAdminCount() > 0) return
    const email = process.env.TIJORI_DEV_ADMIN_EMAIL?.trim()
    const password = process.env.TIJORI_DEV_ADMIN_PASSWORD
    if (!email || !password || password.length < 8) return
    await this.createDevAdmin({
      name: process.env.TIJORI_DEV_ADMIN_NAME?.trim() || 'Developer Admin',
      email,
      phone: process.env.TIJORI_DEV_ADMIN_PHONE?.trim() || '',
      password,
      role: 'dev_owner',
    })
  }

  async createDevAdmin(input: {
    name: string
    email: string
    phone?: string
    password: string
    role: DevAdminRole
  }): Promise<DevAdmin> {
    const email = normalizeEmail(input.email)
    const existing = this.db.prepare('SELECT id FROM dev_admins WHERE email = ?').get(email) as { id: string } | undefined
    if (existing) {
      throw new AuthStoreError(409, 'A developer admin account with that email already exists.')
    }
    const passwordHash = await hashPassword(input.password)
    const id = randomUUID()
    const now = new Date().toISOString()
    const phone = (input.phone ?? '').trim()

    this.db.prepare(
      'INSERT INTO dev_admins (id, name, email, phone, password_hash, role, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
    ).run(id, input.name.trim(), email, phone, passwordHash, input.role, now)

    return {
      id,
      name: input.name.trim(),
      email,
      phone,
      role: input.role,
      active: true,
      createdAt: now,
    }
  }

  async authenticateDevAdmin(emailInput: string, password: string): Promise<DevAdmin | null> {
    const email = normalizeEmail(emailInput)
    const row = this.db.prepare('SELECT * FROM dev_admins WHERE email = ?').get(email) as RawDevAdminRow | undefined
    if (!row || row.active !== 1) return null
    const valid = await verifyPassword(password, row.password_hash)
    if (!valid) return null
    return mapDevAdmin(row)
  }

  createDevSession(devAdminId: string): { token: string; expiresAt: string } {
    const rawToken = randomBytes(32).toString('base64url')
    const tokenHash = hashToken(rawToken)
    const sessionId = randomUUID()
    const now = new Date()
    const expiresAt = new Date(now.getTime() + SESSION_DURATION_MS).toISOString()

    this.db.prepare(
      'INSERT INTO dev_sessions (id, token_hash, dev_admin_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(sessionId, tokenHash, devAdminId, expiresAt, now.toISOString())

    return { token: rawToken, expiresAt }
  }

  getDevSessionByToken(rawToken: string): DevSessionContext | null {
    if (!rawToken || rawToken.length < 16) return null
    const tokenHash = hashToken(rawToken)
    const row = this.db.prepare(`
      SELECT
        s.id AS session_id,
        s.expires_at AS expires_at,
        a.id AS id,
        a.name AS name,
        a.email AS email,
        a.phone AS phone,
        a.role AS role,
        a.active AS active,
        a.created_at AS created_at,
        a.password_hash AS password_hash
      FROM dev_sessions s
      JOIN dev_admins a ON a.id = s.dev_admin_id
      WHERE s.token_hash = ?
    `).get(tokenHash) as (RawDevAdminRow & { session_id: string; expires_at: string }) | undefined

    if (!row) return null
    if (row.expires_at <= new Date().toISOString() || row.active !== 1) {
      this.db.prepare('DELETE FROM dev_sessions WHERE id = ?').run(row.session_id)
      return null
    }
    return {
      sessionId: row.session_id,
      expiresAt: row.expires_at,
      admin: mapDevAdmin(row),
    }
  }

  deleteDevSessionByToken(rawToken: string) {
    if (!rawToken) return
    this.db.prepare('DELETE FROM dev_sessions WHERE token_hash = ?').run(hashToken(rawToken))
  }

  deleteDevSessionsForAdmin(devAdminId: string) {
    this.db.prepare('DELETE FROM dev_sessions WHERE dev_admin_id = ?').run(devAdminId)
  }

  listDevAdmins(): DevAdmin[] {
    const rows = this.db.prepare(
      'SELECT * FROM dev_admins ORDER BY CASE role WHEN \'dev_owner\' THEN 0 ELSE 1 END, created_at ASC',
    ).all() as unknown as RawDevAdminRow[]
    return rows.map(mapDevAdmin)
  }

  async updateDevAdmin(input: {
    targetId: string
    actorId: string
    name?: string
    phone?: string
    active?: boolean
    newPassword?: string
  }): Promise<DevAdmin> {
    const target = this.db.prepare('SELECT * FROM dev_admins WHERE id = ?').get(input.targetId) as RawDevAdminRow | undefined
    if (!target) throw new AuthStoreError(404, 'Developer staff account not found.')
    if (target.role === 'dev_owner' && input.active === false) {
      throw new AuthStoreError(400, 'The primary developer owner account cannot be deactivated.')
    }
    if (target.id === input.actorId && input.active === false) {
      throw new AuthStoreError(400, 'You cannot deactivate your own account.')
    }

    const nextName = input.name !== undefined ? input.name.trim() : target.name
    const nextPhone = input.phone !== undefined ? input.phone.trim() : (target.phone ?? '')
    const nextActive = input.active !== undefined ? (input.active ? 1 : 0) : target.active

    if (input.newPassword) {
      const passwordHash = await hashPassword(input.newPassword)
      this.db.prepare(
        'UPDATE dev_admins SET name = ?, phone = ?, active = ?, password_hash = ? WHERE id = ?',
      ).run(nextName, nextPhone, nextActive, passwordHash, target.id)
      this.deleteDevSessionsForAdmin(target.id)
    } else {
      this.db.prepare(
        'UPDATE dev_admins SET name = ?, phone = ?, active = ? WHERE id = ?',
      ).run(nextName, nextPhone, nextActive, target.id)
    }

    if (nextActive === 0) {
      this.deleteDevSessionsForAdmin(target.id)
    }

    const updated = this.db.prepare('SELECT * FROM dev_admins WHERE id = ?').get(target.id) as RawDevAdminRow
    return mapDevAdmin(updated)
  }

  async changeDevAdminPassword(devAdminId: string, currentPassword: string, newPassword: string): Promise<void> {
    const row = this.db.prepare('SELECT * FROM dev_admins WHERE id = ?').get(devAdminId) as RawDevAdminRow | undefined
    if (!row || row.active !== 1) throw new AuthStoreError(404, 'Account not found.')
    const valid = await verifyPassword(currentPassword, row.password_hash)
    if (!valid) throw new AuthStoreError(401, 'Current password is incorrect.')
    const nextHash = await hashPassword(newPassword)
    this.db.prepare('UPDATE dev_admins SET password_hash = ? WHERE id = ?').run(nextHash, devAdminId)
  }

  // ---------------- Demo Requests ----------------

  createDemoRequest(input: {
    workspaceName: string
    fullName: string
    email: string
    phone: string
    message?: string
  }): DemoRequestRecord {
    const id = randomUUID()
    const now = new Date().toISOString()
    const email = normalizeEmail(input.email)
    const phone = input.phone.trim()
    const message = (input.message ?? '').trim()

    this.db.prepare(`
      INSERT INTO demo_requests (
        id, workspace_name, full_name, email, phone, message, status, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'new', '', ?, ?)
    `).run(id, input.workspaceName.trim(), input.fullName.trim(), email, phone, message, now, now)

    const row = this.db.prepare('SELECT * FROM demo_requests WHERE id = ?').get(id) as RawDemoRequestRow
    return mapDemoRequest(row)
  }

  listDemoRequests(): DemoRequestRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM demo_requests ORDER BY CASE status WHEN \'new\' THEN 0 WHEN \'contacted\' THEN 1 WHEN \'approved\' THEN 2 ELSE 3 END, created_at DESC',
    ).all() as unknown as RawDemoRequestRow[]
    return rows.map(mapDemoRequest)
  }

  updateDemoRequest(input: {
    id: string
    status?: DemoRequestStatus
    notes?: string
    createdWorkspaceId?: string | null
    createdUserId?: string | null
  }): DemoRequestRecord {
    const current = this.db.prepare('SELECT * FROM demo_requests WHERE id = ?').get(input.id) as RawDemoRequestRow | undefined
    if (!current) throw new AuthStoreError(404, 'Demo request not found.')

    const nextStatus = input.status ?? current.status
    const nextNotes = input.notes !== undefined ? input.notes.trim() : current.notes
    const nextWorkspaceId = input.createdWorkspaceId !== undefined ? input.createdWorkspaceId : current.created_workspace_id
    const nextUserId = input.createdUserId !== undefined ? input.createdUserId : current.created_user_id
    const now = new Date().toISOString()

    this.db.prepare(`
      UPDATE demo_requests
      SET status = ?, notes = ?, created_workspace_id = ?, created_user_id = ?, updated_at = ?
      WHERE id = ?
    `).run(nextStatus, nextNotes, nextWorkspaceId, nextUserId, now, input.id)

    const updated = this.db.prepare('SELECT * FROM demo_requests WHERE id = ?').get(input.id) as RawDemoRequestRow
    return mapDemoRequest(updated)
  }

  deleteDemoRequest(id: string): void {
    const result = this.db.prepare('DELETE FROM demo_requests WHERE id = ?').run(id)
    if (Number(result.changes) === 0) throw new AuthStoreError(404, 'Demo request not found.')
  }

  // ---------------- Dev Admin Customer Management ----------------

  listAllWorkspaces(): WorkspaceSummary[] {
    const rows = this.db.prepare(`
      SELECT
        w.id,
        w.name,
        w.slug,
        w.created_at,
        COUNT(u.id) AS user_count,
        SUM(CASE WHEN u.active = 1 THEN 1 ELSE 0 END) AS active_user_count
      FROM workspaces w
      LEFT JOIN users u ON u.workspace_id = w.id
      GROUP BY w.id
      ORDER BY w.created_at DESC
    `).all() as unknown as Array<RawWorkspaceRow & { user_count: number; active_user_count: number | null }>

    return rows.map((row) => ({
      ...mapWorkspace(row),
      userCount: Number(row.user_count ?? 0),
      activeUserCount: Number(row.active_user_count ?? 0),
    }))
  }

  listAllUsersWithWorkspace(): CustomerUserWithWorkspace[] {
    const rows = this.db.prepare(`
      SELECT
        u.*,
        w.name AS workspace_name,
        w.slug AS workspace_slug
      FROM users u
      JOIN workspaces w ON w.id = u.workspace_id
      ORDER BY u.created_at DESC
    `).all() as unknown as Array<RawUserRow & { workspace_name: string; workspace_slug: string }>

    return rows.map((row) => ({
      ...mapUser(row),
      workspaceName: row.workspace_name,
      workspaceSlug: row.workspace_slug,
    }))
  }

  async devUpdateCustomerUser(input: {
    userId: string
    name?: string
    email?: string
    phone?: string
    role?: UserRole
    active?: boolean
    newPassword?: string
  }): Promise<CustomerUserWithWorkspace> {
    const target = this.db.prepare('SELECT * FROM users WHERE id = ?').get(input.userId) as RawUserRow | undefined
    if (!target) throw new AuthStoreError(404, 'Customer user account not found.')

    const nextEmail = input.email !== undefined ? normalizeEmail(input.email) : target.email
    if (nextEmail !== target.email) {
      const conflict = this.db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(nextEmail, target.id) as { id: string } | undefined
      if (conflict) throw new AuthStoreError(409, 'Another account already uses that email address.')
    }

    const nextName = input.name !== undefined ? input.name.trim() : target.name
    const nextPhone = input.phone !== undefined ? input.phone.trim() : (target.phone ?? '')
    const nextRole = input.role ?? (target.role as UserRole)
    const nextActive = input.active !== undefined ? (input.active ? 1 : 0) : target.active

    if (input.newPassword) {
      const passwordHash = await hashPassword(input.newPassword)
      this.db.prepare(
        'UPDATE users SET name = ?, email = ?, phone = ?, role = ?, active = ?, password_hash = ? WHERE id = ?',
      ).run(nextName, nextEmail, nextPhone, nextRole, nextActive, passwordHash, target.id)
      this.deleteSessionsForUser(target.id)
    } else {
      this.db.prepare(
        'UPDATE users SET name = ?, email = ?, phone = ?, role = ?, active = ? WHERE id = ?',
      ).run(nextName, nextEmail, nextPhone, nextRole, nextActive, target.id)
    }

    if (nextActive === 0) {
      this.deleteSessionsForUser(target.id)
    }

    const row = this.db.prepare(`
      SELECT u.*, w.name AS workspace_name, w.slug AS workspace_slug
      FROM users u JOIN workspaces w ON w.id = u.workspace_id
      WHERE u.id = ?
    `).get(target.id) as RawUserRow & { workspace_name: string; workspace_slug: string }

    return {
      ...mapUser(row),
      workspaceName: row.workspace_name,
      workspaceSlug: row.workspace_slug,
    }
  }

  deleteCustomerUser(userId: string): void {
    const result = this.db.prepare('DELETE FROM users WHERE id = ?').run(userId)
    if (Number(result.changes) === 0) throw new AuthStoreError(404, 'Customer user account not found.')
  }

  // ---------------- Public Portal Contact Settings ----------------

  getPortalSettings(): PortalSettings {
    const rows = this.db.prepare('SELECT key, value FROM app_settings').all() as Array<{ key: string; value: string }>
    const map = new Map(rows.map((r) => [r.key, r.value]))
    return {
      contactEmail: map.get('contact_email') ?? (process.env.TIJORI_CONTACT_EMAIL?.trim() || ''),
      contactPhone: map.get('contact_phone') ?? (process.env.TIJORI_CONTACT_PHONE?.trim() || ''),
      contactWhatsApp: map.get('contact_whatsapp') ?? (process.env.TIJORI_CONTACT_WHATSAPP?.trim() || ''),
      demoNote:
        map.get('demo_note') ??
        'Request a live demo below. After verification, our team will create your active Tijori account with your email, phone number, and requested password.',
    }
  }

  updatePortalSettings(patch: Partial<PortalSettings>): PortalSettings {
    const now = new Date().toISOString()
    const upsert = this.db.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `)
    const entries: Array<[string, string | undefined]> = [
      ['contact_email', patch.contactEmail],
      ['contact_phone', patch.contactPhone],
      ['contact_whatsapp', patch.contactWhatsApp],
      ['demo_note', patch.demoNote],
    ]
    for (const [key, val] of entries) {
      if (val !== undefined) upsert.run(key, val.trim(), now)
    }
    return this.getPortalSettings()
  }
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>()

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
  ) {}

  check(key: string): boolean {
    const now = Date.now()
    const cutoff = now - this.windowMs
    const recent = (this.hits.get(key) ?? []).filter((timestamp) => timestamp > cutoff)
    if (recent.length >= this.maxAttempts) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        const filtered = v.filter((t) => t > cutoff)
        if (filtered.length === 0) this.hits.delete(k)
        else this.hits.set(k, filtered)
      }
    }
    return true
  }
}
