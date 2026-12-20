const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const projectRoot = path.resolve(__dirname, '..')
const outputDirectory = path.join(projectRoot, 'desktop-build')
const databasePath = path.join(outputDirectory, 'initial.db')
const migrationsDirectory = path.join(projectRoot, 'prisma', 'migrations')

fs.mkdirSync(outputDirectory, { recursive: true })
fs.rmSync(databasePath, { force: true })

const database = new DatabaseSync(databasePath)
try {
  database.exec(`
    CREATE TABLE "_prisma_migrations" (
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

  const migrations = fs.readdirSync(migrationsDirectory)
    .filter((name) => fs.statSync(path.join(migrationsDirectory, name)).isDirectory())
    .sort()

  for (const migrationName of migrations) {
    const migrationPath = path.join(migrationsDirectory, migrationName, 'migration.sql')
    const migrationSql = fs.readFileSync(migrationPath, 'utf8')
    const checksum = createHash('sha256').update(migrationSql).digest('hex')
    const insertMigration = database.prepare(`
      INSERT INTO "_prisma_migrations"
        ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count")
      VALUES (?, ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, 1)
    `)

    database.exec('BEGIN')
    try {
      database.exec(migrationSql)
      insertMigration.run(createHash('sha256').update(migrationName).digest('hex'), checksum, migrationName)
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw new Error(`Failed to apply desktop database migration ${migrationName}: ${error.message}`)
    }
  }

  const dataTables = database.prepare(`
    SELECT "name"
    FROM "sqlite_master"
    WHERE "type" = 'table'
      AND "name" NOT LIKE 'sqlite_%'
      AND "name" != '_prisma_migrations'
  `).all()

  const populatedTables = dataTables.flatMap(({ name }) => {
    const escapedName = name.replace(/"/g, '""')
    const { count } = database.prepare(`SELECT COUNT(*) AS "count" FROM "${escapedName}"`).get()
    return count > 0 ? [`${name} (${count} records)`] : []
  })

  if (populatedTables.length > 0) {
    throw new Error(`Installer database template must be empty. Found records in: ${populatedTables.join(', ')}`)
  }
} finally {
  database.close()
}

console.log(`Created desktop database template with ${fs.readdirSync(migrationsDirectory).filter((name) => fs.statSync(path.join(migrationsDirectory, name)).isDirectory()).length} migrations: ${databasePath}`)
