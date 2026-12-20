import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PrismaClient } from '@prisma/client'
import type { SessionContext } from './auth-store.js'

export type RequestTenantContext = {
  prisma: PrismaClient
  workspaceId: string
  session?: SessionContext
}

export const tenantContextStorage = new AsyncLocalStorage<RequestTenantContext>()

export function findMigrationsDirectory(): string {
  const baseDir = typeof __dirname === 'string' ? __dirname : process.cwd()
  const candidates = [
    process.env.TIJORI_MIGRATIONS_DIR,
    resolve(process.cwd(), 'prisma', 'migrations'),
    resolve(process.cwd(), '..', '..', 'prisma', 'migrations'),
    resolve(baseDir, '..', 'prisma', 'migrations'),
    resolve(baseDir, '..', '..', 'prisma', 'migrations'),
  ].filter((value): value is string => Boolean(value))

  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      return candidate
    }
  }

  throw new Error(
    `Could not locate Prisma migrations directory. Checked: ${candidates.join(', ')}. Set TIJORI_MIGRATIONS_DIR if needed.`,
  )
}

export function applyPrismaMigrationsToSqlite(databasePath: string, migrationsDir?: string): void {
  const resolvedMigrationsDir = migrationsDir ?? findMigrationsDirectory()
  const database = new DatabaseSync(databasePath)
  try {
    database.exec('PRAGMA journal_mode = WAL;')
    database.exec('PRAGMA synchronous = FULL;')
    database.exec('PRAGMA busy_timeout = 5000;')
    database.exec('PRAGMA foreign_keys = ON;')
    database.exec(`
      CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "checksum" TEXT NOT NULL,
        "finished_at" DATETIME,
        "migration_name" TEXT NOT NULL,
        "logs" TEXT,
        "rolled_back_at" DATETIME,
        "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "applied_steps_count" INTEGER NOT NULL DEFAULT 0
      );
    `)

    const appliedRows = database.prepare(
      'SELECT "migration_name" FROM "_prisma_migrations" WHERE "rolled_back_at" IS NULL',
    ).all() as Array<{ migration_name: string }>
    const applied = new Set(appliedRows.map((row) => row.migration_name))

    const migrations = readdirSync(resolvedMigrationsDir)
      .filter((name) => /^\d/.test(name) && statSync(join(resolvedMigrationsDir, name)).isDirectory())
      .sort()

    for (const migrationName of migrations) {
      if (applied.has(migrationName)) continue
      const migrationPath = join(resolvedMigrationsDir, migrationName, 'migration.sql')
      if (!existsSync(migrationPath)) continue
      const migrationSql = readFileSync(migrationPath, 'utf8')
      const checksum = createHash('sha256').update(migrationSql).digest('hex')
      const insertMigration = database.prepare(`
        INSERT INTO "_prisma_migrations"
          ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count")
        VALUES (?, ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, 1)
      `)

      database.exec('BEGIN')
      try {
        database.exec(migrationSql)
        insertMigration.run(
          createHash('sha256').update(migrationName).digest('hex'),
          checksum,
          migrationName,
        )
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`Failed to apply migration ${migrationName}: ${message}`)
      }
    }
  } finally {
    database.close()
  }
}

function toSqliteUrl(filePath: string): string {
  return `file:${filePath.replace(/\\/g, '/')}`
}

function assertValidWorkspaceId(workspaceId: string): void {
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(workspaceId)) {
    throw new Error('Invalid workspace identifier.')
  }
}

type PoolEntry = {
  workspaceId: string
  dbPath: string
  client: PrismaClient
  ready: Promise<void>
  lastUsedAt: number
  activeCount: number
}

export class TenantDbManager {
  readonly workspacesDir: string
  private readonly pool = new Map<string, PoolEntry>()
  private readonly maxClients: number
  private readonly migrationsDir: string
  private readonly ensureSchemas: (client: PrismaClient) => Promise<void>

  constructor(options: {
    dataDir: string
    ensureSchemas: (client: PrismaClient) => Promise<void>
    maxClients?: number
    migrationsDir?: string
  }) {
    this.workspacesDir = join(options.dataDir, 'workspaces')
    mkdirSync(this.workspacesDir, { recursive: true })
    this.ensureSchemas = options.ensureSchemas
    this.maxClients = options.maxClients ?? 25
    this.migrationsDir = options.migrationsDir ?? findMigrationsDirectory()
  }

  getWorkspaceDbPath(workspaceId: string): string {
    assertValidWorkspaceId(workspaceId)
    return join(this.workspacesDir, `${workspaceId}.db`)
  }

  async initializeWorkspaceDb(workspaceId: string): Promise<string> {
    const dbPath = this.getWorkspaceDbPath(workspaceId)
    applyPrismaMigrationsToSqlite(dbPath, this.migrationsDir)
    return dbPath
  }

  async acquire(workspaceId: string): Promise<{ client: PrismaClient; release: () => void }> {
    assertValidWorkspaceId(workspaceId)
    let entry = this.pool.get(workspaceId)
    if (!entry) {
      await this.evictIfNeeded()
      const dbPath = this.getWorkspaceDbPath(workspaceId)
      applyPrismaMigrationsToSqlite(dbPath, this.migrationsDir)
      const client = new PrismaClient({
        datasources: {
          db: {
            url: toSqliteUrl(dbPath),
          },
        },
      })
      const created: PoolEntry = {
        workspaceId,
        dbPath,
        client,
        ready: this.ensureSchemas(client),
        lastUsedAt: Date.now(),
        activeCount: 0,
      }
      this.pool.set(workspaceId, created)
      entry = created
    }

    entry.activeCount += 1
    entry.lastUsedAt = Date.now()
    try {
      await entry.ready
    } catch (error) {
      entry.activeCount -= 1
      this.pool.delete(workspaceId)
      await entry.client.$disconnect().catch(() => {})
      throw error
    }

    let released = false
    return {
      client: entry.client,
      release: () => {
        if (released) return
        released = true
        entry!.activeCount = Math.max(0, entry!.activeCount - 1)
        entry!.lastUsedAt = Date.now()
      },
    }
  }

  async createBackupSnapshot(workspaceId: string): Promise<{ buffer: Buffer; fileName: string }> {
    assertValidWorkspaceId(workspaceId)
    const { client, release } = await this.acquire(workspaceId)
    const snapshotPath = join(this.workspacesDir, `.backup-${workspaceId}-${randomUUID()}.db`)
    try {
      const escapedPath = snapshotPath.replace(/\\/g, '/').replace(/'/g, "''")
      await client.$executeRawUnsafe(`VACUUM INTO '${escapedPath}'`)
      const buffer = readFileSync(snapshotPath)
      return {
        buffer,
        fileName: `tijori-backup-${new Date().toISOString().slice(0, 10)}.db`,
      }
    } finally {
      release()
      rmSync(snapshotPath, { force: true })
    }
  }

  private async evictIfNeeded(): Promise<void> {
    if (this.pool.size < this.maxClients) return
    const candidates = Array.from(this.pool.values())
      .filter((entry) => entry.activeCount === 0)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)

    const toEvict = candidates.slice(0, Math.max(1, this.pool.size - this.maxClients + 1))
    for (const entry of toEvict) {
      this.pool.delete(entry.workspaceId)
      await entry.client.$disconnect().catch(() => {})
    }
  }

  async closeAll(): Promise<void> {
    const entries = Array.from(this.pool.values())
    this.pool.clear()
    await Promise.all(
      entries.map(async (entry) => {
        await entry.client.$executeRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {})
        await entry.client.$disconnect().catch(() => {})
      }),
    )
  }
}

export function createScopedPrismaProxy(fallbackClient: PrismaClient | null): PrismaClient {
  const getActiveClient = (): PrismaClient => {
    const ctx = tenantContextStorage.getStore()
    if (ctx) return ctx.prisma
    if (fallbackClient) return fallbackClient
    throw new Error('No active workspace database context for this request.')
  }

  return new Proxy({} as PrismaClient, {
    get(_target, prop) {
      const client = getActiveClient()
      const value = Reflect.get(client, prop, client)
      return typeof value === 'function' ? value.bind(client) : value
    },
    has(_target, prop) {
      return prop in getActiveClient()
    },
  })
}
