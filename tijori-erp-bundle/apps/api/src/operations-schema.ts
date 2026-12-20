import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'

// This exact SQL is also the additive migration; keep both in sync.
export const operationsMigrationSql = `-- CreateTable
CREATE TABLE IF NOT EXISTS "Karigar" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "specialty" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ServiceOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reference" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "deliveryDate" DATETIME NOT NULL,
    "estimate" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'received',
    "karigarId" TEXT,
    "metal" TEXT NOT NULL,
    "purity" TEXT NOT NULL,
    "issuedWeight" DECIMAL NOT NULL DEFAULT 0,
    "metalIssued" BOOLEAN NOT NULL DEFAULT false,
    "returnedWeight" DECIMAL NOT NULL DEFAULT 0,
    "wastageWeight" DECIMAL NOT NULL DEFAULT 0,
    "wage" DECIMAL NOT NULL DEFAULT 0,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ServiceOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ServiceOrder_karigarId_fkey" FOREIGN KEY ("karigarId") REFERENCES "Karigar" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SavingsScheme" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reference" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "monthlyAmount" DECIMAL NOT NULL,
    "months" INTEGER NOT NULL,
    "bonusAmount" DECIMAL NOT NULL DEFAULT 0,
    "startDate" DATETIME NOT NULL,
    "maturityDate" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "redeemedAt" DATETIME,
    "redemptionReference" TEXT,
    "redemptionTransactionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SavingsScheme_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SavingsScheme_redemptionTransactionId_fkey" FOREIGN KEY ("redemptionTransactionId") REFERENCES "CustomerTransaction" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SchemePayment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "schemeId" TEXT NOT NULL,
    "installment" INTEGER NOT NULL,
    "amount" DECIMAL NOT NULL,
    "reference" TEXT NOT NULL,
    "paidAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SchemePayment_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "SavingsScheme" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ServiceOrder_reference_key" ON "ServiceOrder"("reference");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ServiceOrder_customerId_createdAt_idx" ON "ServiceOrder"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ServiceOrder_karigarId_status_idx" ON "ServiceOrder"("karigarId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ServiceOrder_status_deliveryDate_idx" ON "ServiceOrder"("status", "deliveryDate");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SavingsScheme_reference_key" ON "SavingsScheme"("reference");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SavingsScheme_redemptionReference_key" ON "SavingsScheme"("redemptionReference");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SavingsScheme_redemptionTransactionId_key" ON "SavingsScheme"("redemptionTransactionId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SavingsScheme_customerId_createdAt_idx" ON "SavingsScheme"("customerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SchemePayment_reference_key" ON "SchemePayment"("reference");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SchemePayment_schemeId_installment_key" ON "SchemePayment"("schemeId", "installment");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AuditLog_entityType_entityId_createdAt_idx" ON "AuditLog"("entityType", "entityId", "createdAt");

`;

/** Additive desktop upgrade: does not rewrite existing inventory or customer records. */
export async function ensureOperationsSchema(prisma: PrismaClient) {
  const migrationName = '20261014120000_workshop_savings_schemes'
  await prisma.$transaction(async (tx) => {
    for (const statement of operationsMigrationSql.split(';').map((sql) => sql.trim()).filter(Boolean)) {
      await tx.$executeRawUnsafe(statement)
    }
    const columns = await tx.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA table_info("_prisma_migrations")')
    if (!columns.some((column) => column.name === 'migration_name')) return
    const applied = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT "id" FROM "_prisma_migrations" WHERE "migration_name" = ? AND "rolled_back_at" IS NULL', migrationName,
    )
    if (applied.length) return
    const checksum = createHash('sha256').update(operationsMigrationSql).digest('hex')
    await tx.$executeRaw`
      INSERT INTO "_prisma_migrations"
      ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count")
      VALUES ('workshop-savings-bootstrap', ${checksum}, CURRENT_TIMESTAMP, ${migrationName}, CURRENT_TIMESTAMP, 1)
    `
  })
}
