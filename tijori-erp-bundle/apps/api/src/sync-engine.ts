import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { z } from 'zod'

export const SYNC_FORMAT_VERSION = 1

// Ordered to satisfy foreign-key dependencies from parents to children.
export const SYNC_TABLES = [
  'Branch',
  'User',
  'Customer',
  'Supplier',
  'Karigar',
  'Product',
  'JewelleryItem',
  'MetalRate',
  'CustomerTransaction',
  'SupplierTransaction',
  'Purchase',
  'PurchaseItem',
  'Sale',
  'SaleItem',
  'Payment',
  'StockMovement',
  'CustomerOrder',
  'CustomerOrderItem',
  'ServiceOrder',
  'SavingsScheme',
  'SchemePayment',
  'AuditLog',
] as const

export type SyncTableName = (typeof SYNC_TABLES)[number]

const SYNC_TABLE_SET = new Set<string>(SYNC_TABLES)

const MUTABLE_UPDATED_AT_TABLES = new Set<string>([
  'Branch',
  'User',
  'Customer',
  'Supplier',
  'Karigar',
  'Product',
  'JewelleryItem',
  'Purchase',
  'Sale',
  'CustomerOrder',
  'ServiceOrder',
  'SavingsScheme',
])

const scalarValueSchema = z.union([z.string(), z.number().finite(), z.boolean(), z.null()])

export const syncSnapshotSchema = z.object({
  formatVersion: z.literal(SYNC_FORMAT_VERSION),
  exportedAt: z.string(),
  tables: z.record(z.string(), z.array(z.record(z.string(), scalarValueSchema))),
})

export type SyncRow = Record<string, string | number | boolean | null>

export type SyncSnapshot = {
  formatVersion: typeof SYNC_FORMAT_VERSION
  exportedAt: string
  tables: Record<string, SyncRow[]>
}

export type SyncMergeStats = {
  inserted: number
  updated: number
  skipped: number
  conflicts: number
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

function toSqlValue(value: unknown): SQLInputValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return value
  if (typeof value === 'bigint') return Number(value)
  return String(value)
}

function toEpochMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed)
      if (Number.isFinite(numeric)) return numeric
    }
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function getExistingTables(db: DatabaseSync): Set<string> {
  const rows = db.prepare(
    'SELECT name FROM sqlite_master WHERE type = \'table\' AND name NOT LIKE \'sqlite_%\'',
  ).all() as Array<{ name: string }>
  return new Set(rows.map((row) => row.name))
}

function getTableColumns(db: DatabaseSync, tableName: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${quoteIdent(tableName)})`).all() as Array<{ name: string }>
  return rows.map((row) => row.name)
}

export function exportDatabaseSnapshot(databasePath: string): SyncSnapshot {
  const db = new DatabaseSync(databasePath)
  try {
    db.exec('PRAGMA busy_timeout = 5000;')
    const existingTables = getExistingTables(db)
    const tables: Record<string, SyncRow[]> = {}

    for (const tableName of SYNC_TABLES) {
      if (!existingTables.has(tableName)) continue
      const columns = getTableColumns(db, tableName)
      if (columns.length === 0) continue
      const selectCols = columns.map(quoteIdent).join(', ')
      const rows = db.prepare(`SELECT ${selectCols} FROM ${quoteIdent(tableName)}`).all() as Array<Record<string, unknown>>
      tables[tableName] = rows.map((row) => {
        const normalized: SyncRow = {}
        for (const col of columns) {
          const val = row[col]
          if (val === null || val === undefined) normalized[col] = null
          else if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') normalized[col] = val
          else if (typeof val === 'bigint') normalized[col] = Number(val)
          else normalized[col] = String(val)
        }
        return normalized
      })
    }

    return {
      formatVersion: SYNC_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      tables,
    }
  } finally {
    db.close()
  }
}

export function mergeDatabaseSnapshot(databasePath: string, snapshot: SyncSnapshot): SyncMergeStats {
  const stats: SyncMergeStats = {
    inserted: 0,
    updated: 0,
    skipped: 0,
    conflicts: 0,
  }

  const db = new DatabaseSync(databasePath)
  try {
    db.exec('PRAGMA journal_mode = WAL;')
    db.exec('PRAGMA synchronous = FULL;')
    db.exec('PRAGMA busy_timeout = 5000;')
    db.exec('PRAGMA foreign_keys = OFF;')

    const existingTables = getExistingTables(db)

    db.exec('BEGIN IMMEDIATE')
    try {
      for (const tableName of SYNC_TABLES) {
        if (!SYNC_TABLE_SET.has(tableName) || !existingTables.has(tableName)) continue
        const incomingRows = snapshot.tables[tableName]
        if (!Array.isArray(incomingRows) || incomingRows.length === 0) continue

        const localColumns = getTableColumns(db, tableName)
        if (!localColumns.includes('id')) continue
        const isMutable = MUTABLE_UPDATED_AT_TABLES.has(tableName) && localColumns.includes('updatedAt')
        const quotedTable = quoteIdent(tableName)
        const selectById = db.prepare(
          isMutable
            ? `SELECT "id", "updatedAt" FROM ${quotedTable} WHERE "id" = ?`
            : `SELECT "id" FROM ${quotedTable} WHERE "id" = ?`,
        )

        const insertCols = localColumns
        const insertSql = `${isMutable ? 'INSERT' : 'INSERT OR IGNORE'} INTO ${quotedTable} (${insertCols.map(quoteIdent).join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')})`
        const insertStmt = db.prepare(insertSql)

        const updateCols = localColumns.filter((col) => col !== 'id')
        const updateStmt = isMutable
          ? db.prepare(
              `UPDATE ${quotedTable} SET ${updateCols.map((col) => `${quoteIdent(col)} = ?`).join(', ')} WHERE "id" = ?`,
            )
          : null

        for (const row of incomingRows) {
          const rowId = row.id
          if (typeof rowId !== 'string' || rowId.length === 0) {
            stats.skipped += 1
            continue
          }

          const existing = selectById.get(rowId) as { id: string; updatedAt?: unknown } | undefined
          if (!existing) {
            const values = insertCols.map((col) => (col in row ? toSqlValue(row[col]) : null))
            try {
              const result = insertStmt.run(...values)
              if (Number(result.changes) > 0) stats.inserted += 1
              else stats.skipped += 1
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              if (message.includes('UNIQUE constraint failed') || message.includes('NOT NULL constraint failed')) {
                stats.conflicts += 1
              } else {
                throw error
              }
            }
            continue
          }

          if (!isMutable || !updateStmt) {
            stats.skipped += 1
            continue
          }

          const incomingUpdatedAt = toEpochMs(row.updatedAt)
          const existingUpdatedAt = toEpochMs(existing.updatedAt)
          if (incomingUpdatedAt <= existingUpdatedAt) {
            stats.skipped += 1
            continue
          }

          const values = [...updateCols.map((col) => (col in row ? toSqlValue(row[col]) : null)), rowId]
          try {
            const result = updateStmt.run(...values)
            if (Number(result.changes) > 0) stats.updated += 1
            else stats.skipped += 1
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (message.includes('UNIQUE constraint failed') || message.includes('NOT NULL constraint failed')) {
              stats.conflicts += 1
            } else {
              throw error
            }
          }
        }
      }

      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    } finally {
      db.exec('PRAGMA foreign_keys = ON;')
    }

    return stats
  } finally {
    db.close()
  }
}

export function hasSyncChanges(stats: SyncMergeStats): boolean {
  return stats.inserted > 0 || stats.updated > 0
}
