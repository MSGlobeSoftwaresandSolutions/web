import Fastify from 'fastify'
import cors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import { PrismaClient } from '@prisma/client'
import { calculateGoldBill, calculatePureGoldWeight } from '@tijori/shared'
import { registerOperationsRoutes } from './operations.js'
import { ensureOperationsSchema } from './operations-schema.js'
import { AuthStore } from './auth-store.js'
import { TenantDbManager, createScopedPrismaProxy, tenantContextStorage } from './tenant-db.js'
import { registerDesktopAuthStub, registerWebAuthAndTenancy } from './auth-routes.js'
import { SyncHub } from './sync-hub.js'
import { DesktopSyncClient } from './desktop-sync.js'

const localEnvPath = resolve(process.cwd(), '.env')
if (existsSync(localEnvPath)) process.loadEnvFile(localEnvPath)

const isDesktopMode = process.env.TIJORI_MODE === 'desktop'
const dataDir = resolve(process.env.TIJORI_DATA_DIR ?? './data')

const desktopPrisma = isDesktopMode
  ? new PrismaClient({
      datasources: {
        db: {
          url: process.env.DATABASE_URL ?? 'file:./dev.db',
        },
      },
    })
  : null

const prisma = createScopedPrismaProxy(desktopPrisma)

const app = Fastify({
  logger: false,
  bodyLimit: 3 * 1024 * 1024,
  trustProxy: process.env.TRUST_PROXY === 'true' || (!isDesktopMode && process.env.NODE_ENV === 'production'),
})

const getActor = () => {
  const session = tenantContextStorage.getStore()?.session
  return session ? `${session.user.name} <${session.user.email}>` : 'local-user'
}

const normaliseLabourRate = (value?: number) => {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return 0
  }

  return value > 1 ? value / 100 : value
}

const quoteSchema = z.object({
  productId: z.string(),
  quantity: z.number().int().positive().default(1),
  discount: z.number().min(0).default(0),
  labourRate: z.number().min(0).max(1).optional(),
  otherTaxRate: z.number().min(0).max(1).optional(),
  taxRate: z.number().min(0).max(1).optional(),
  goldRatePer10g: z.number().positive(),
  branchId: z.string().optional(),
})

const productSchema = z.object({
  sku: z.string().trim().min(1).max(80),
  barcode: z.string().trim().max(80).default(''),
  name: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(80),
  metal: z.string().trim().min(1).max(80),
  purity: z.string().trim().min(1).max(40),
  grossWeight: z.number().finite().nonnegative(),
  netMetalWeight: z.number().finite().nonnegative(),
  makingCharge: z.number().finite().nonnegative(),
  sellPrice: z.number().finite().nonnegative(),
  stock: z.number().int().nonnegative(),
  imageUrl: z
    .string()
    .max(2_100_000)
    .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
    .nullable()
    .optional(),
})

const serializeProduct = (product: {
  id: string
  sku: string
  barcode: string | null
  name: string
  category: string
  metal: string | null
  purity: string | null
  imageUrl: string | null
  grossWeight: unknown
  netMetalWeight: unknown
  makingCharge: unknown
  sellPrice: unknown
  stock: number
}) => ({
  id: product.id,
  sku: product.sku,
  barcode: product.barcode ?? '',
  name: product.name,
  category: product.category,
  metal: product.metal ?? 'Gold',
  purity: product.purity ?? '916',
  imageUrl: product.imageUrl,
  grossWeight: Number(product.grossWeight ?? 0),
  netMetalWeight: Number(product.netMetalWeight ?? 0),
  makingCharges: Number(product.makingCharge ?? 0),
  stoneValue: 0,
  otherCharges: 0,
  sellPrice: Number(product.sellPrice),
  stock: product.stock,
})

const corsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((item) => item.trim()).filter(Boolean)
  : null

if (isDesktopMode) {
  app.register(cors, { origin: true })
} else if (corsOrigins && corsOrigins.length > 0) {
  app.register(cors, { origin: corsOrigins, credentials: true })
} else {
  app.register(cors, { origin: false })
}

const syncHub = new SyncHub()
const desktopSync = isDesktopMode
  ? new DesktopSyncClient({
      dataDir,
      databaseUrl: process.env.DATABASE_URL ?? 'file:./dev.db',
      syncHub,
    })
  : null

const authStore = isDesktopMode ? null : new AuthStore(dataDir)
const tenantDb = isDesktopMode
  ? null
  : new TenantDbManager({
      dataDir,
      ensureSchemas: ensureCoreSchemas,
    })

if (isDesktopMode) {
  registerDesktopAuthStub(app, syncHub, desktopSync!)
} else {
  registerWebAuthAndTenancy(app, authStore!, tenantDb!, syncHub)
}

registerOperationsRoutes(app, prisma, getActor)

app.get('/api/bullion-rates', async (request, reply) => {
  try {
    const goldApiKey = process.env.GOLDAPI_KEY
    const response = await fetch('https://www.goldapi.io/api/XAU/INR', {
      headers: { Accept: 'application/json', 'x-access-token': goldApiKey ?? '' },
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error(`Provider returned ${response.status}`)
    const data = await response.json() as { price?: number; updatedAt?: string; timestamp?: number; date?: string; currency?: string; symbol?: string; metal?: string }
    const priceInrPerOunce = Number(data.price)
    const timestampMs = Number(data.timestamp) * 1000
    const updatedAt = data.updatedAt ?? data.date ?? (Number.isFinite(timestampMs) && timestampMs > 0 ? new Date(timestampMs).toISOString() : undefined)
    const updatedAtMs = updatedAt ? new Date(updatedAt).getTime() : Number.NaN
    if (!Number.isFinite(priceInrPerOunce) || priceInrPerOunce <= 0 || !Number.isFinite(updatedAtMs) || data.currency !== 'INR') {
      throw new Error('Provider response did not include a valid INR spot price and timestamp')
    }
    return {
      ok: true,
      symbol: 'XAU',
      priceInrPerOunce,
      updatedAt,
      ageSeconds: Math.max(0, Math.floor((Date.now() - updatedAtMs) / 1000)),
      currency: 'INR',
      source: 'GoldAPI.io · Global spot',
    }
  } catch (error) {
    request.log.warn({ err: error }, 'Bullion rate provider request failed')
    return reply.code(502).send({ ok: false, message: 'Could not load the global gold spot quote. Try again shortly.' })
  }
})

const defaultUiDist = resolve(process.cwd(), 'dist')
const resolvedUiDist = process.env.TIJORI_UI_DIST
  ? resolve(process.env.TIJORI_UI_DIST)
  : (!isDesktopMode && existsSync(resolve(defaultUiDist, 'index.html')) ? defaultUiDist : null)

if (resolvedUiDist) {
  app.register(fastifyStatic, { root: resolvedUiDist })
  app.get('/', async (_request, reply) => reply.sendFile('index.html'))
  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' && !request.url.startsWith('/api')) {
      return reply.sendFile('index.html')
    }

    return reply.code(404).send({ ok: false, message: 'Route not found' })
  })
}

async function ensureSupplierLedgerSchema(db: PrismaClient = prisma) {
  const columns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("Supplier")',
  )
  if (!columns.some((column) => column.name === 'company')) {
    await db.$executeRawUnsafe(
      'ALTER TABLE "Supplier" ADD COLUMN "company" TEXT NOT NULL DEFAULT \'\'',
    )
  }

  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "SupplierTransaction" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "supplierId" TEXT NOT NULL,
      "type" TEXT NOT NULL,
      "reference" TEXT NOT NULL,
      "description" TEXT NOT NULL DEFAULT '',
      "baseWeight" DECIMAL NOT NULL,
      "purity" TEXT NOT NULL DEFAULT '24K',
      "pureGoldWeight" DECIMAL NOT NULL DEFAULT 0,
      "labourRate" DECIMAL NOT NULL DEFAULT 0,
      "labourWeight" DECIMAL NOT NULL DEFAULT 0,
      "otherTaxRate" DECIMAL NOT NULL DEFAULT 0,
      "otherTaxWeight" DECIMAL NOT NULL DEFAULT 0,
      "totalWeight" DECIMAL NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "SupplierTransaction_supplierId_fkey"
        FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE
    )
  `)
  const transactionColumns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("SupplierTransaction")',
  )
  if (!transactionColumns.some((column) => column.name === 'labourRate')) {
    await db.$executeRawUnsafe(
      'ALTER TABLE "SupplierTransaction" ADD COLUMN "labourRate" DECIMAL NOT NULL DEFAULT 0',
    )
  }
  if (!transactionColumns.some((column) => column.name === 'purity')) {
    await db.$executeRawUnsafe(
      'ALTER TABLE "SupplierTransaction" ADD COLUMN "purity" TEXT NOT NULL DEFAULT \'24K\'',
    )
  }
  if (!transactionColumns.some((column) => column.name === 'pureGoldWeight')) {
    await db.$executeRawUnsafe(
      'ALTER TABLE "SupplierTransaction" ADD COLUMN "pureGoldWeight" DECIMAL NOT NULL DEFAULT 0',
    )
    // Before purity was stored, every baseWeight in the supplier ledger already meant pure gold.
    await db.$executeRawUnsafe(
      'UPDATE "SupplierTransaction" SET "pureGoldWeight" = "baseWeight" WHERE "pureGoldWeight" = 0 AND "baseWeight" != 0',
    )
  }
  if (!transactionColumns.some((column) => column.name === 'otherTaxRate')) {
    await db.$executeRawUnsafe(
      'ALTER TABLE "SupplierTransaction" ADD COLUMN "otherTaxRate" DECIMAL NOT NULL DEFAULT 0',
    )
  }
  await db.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "SupplierTransaction_supplierId_createdAt_idx"
    ON "SupplierTransaction"("supplierId", "createdAt")
  `)

  const migrationColumns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("_prisma_migrations")',
  )
  if (migrationColumns.some((column) => column.name === 'migration_name')) {
    const migrationName = '20261009100500_supplier_gold_ledger'
    const appliedMigrations = await db.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT "id" FROM "_prisma_migrations" WHERE "migration_name" = ? AND "rolled_back_at" IS NULL',
      migrationName,
    )
    if (appliedMigrations.length === 0) {
      // Keep existing desktop profiles aligned with the migration history after the idempotent schema upgrade.
      await db.$executeRaw`
        INSERT INTO "_prisma_migrations"
          ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count")
        VALUES
          (
            'supplier-gold-ledger-bootstrap',
            'c0085318ed6da30f5d0202d0dc6679c0d73dc148c470d587d34f19728ac9fc53',
            CURRENT_TIMESTAMP,
            ${migrationName},
            CURRENT_TIMESTAMP,
            1
          )
      `
    }
  }
}

async function getSupplierBalance(supplierId: string) {
  const transactions = await prisma.supplierTransaction.findMany({
    where: { supplierId },
    select: { type: true, totalWeight: true },
  })

  const balance = transactions.reduce(
    (balance, transaction) =>
      balance + Number(transaction.totalWeight) * (transaction.type === 'payment' ? -1 : 1),
    0,
  )
  return Number(balance.toFixed(3))
}

async function ensureCustomerCreditSchema(db: PrismaClient = prisma) {
  const customerColumns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("Customer")',
  )
  if (!customerColumns.some((column) => column.name === 'tier')) {
    await db.$executeRawUnsafe(
      'ALTER TABLE "Customer" ADD COLUMN "tier" TEXT NOT NULL DEFAULT \'Retail\'',
    )
  }

  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CustomerTransaction" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "customerId" TEXT NOT NULL,
      "type" TEXT NOT NULL,
      "reference" TEXT NOT NULL,
      "description" TEXT NOT NULL DEFAULT '',
      "amount" DECIMAL NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "CustomerTransaction_customerId_fkey"
        FOREIGN KEY ("customerId") REFERENCES "Customer" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE
    )
  `)
  await db.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "CustomerTransaction_customerId_createdAt_idx"
    ON "CustomerTransaction"("customerId", "createdAt")
  `)

  const migrationColumns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("_prisma_migrations")',
  )
  if (migrationColumns.some((column) => column.name === 'migration_name')) {
    const migrationName = '20261009103500_customer_credit_ledger'
    const appliedMigrations = await db.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT "id" FROM "_prisma_migrations" WHERE "migration_name" = ? AND "rolled_back_at" IS NULL',
      migrationName,
    )
    if (appliedMigrations.length === 0) {
      await db.$executeRaw`
        INSERT INTO "_prisma_migrations"
          ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count")
        VALUES
          (
            'customer-credit-ledger-bootstrap',
            'a8bf128636742a86e10e42f291178df220d0aacaa72c862f5f7e7c71a033a15a',
            CURRENT_TIMESTAMP,
            ${migrationName},
            CURRENT_TIMESTAMP,
            1
          )
      `
    }
  }
}

async function ensureProductImageSchema(db: PrismaClient = prisma) {
  const columns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("Product")',
  )
  if (!columns.some((column) => column.name === 'imageUrl')) {
    await db.$executeRawUnsafe('ALTER TABLE "Product" ADD COLUMN "imageUrl" TEXT')
  }

  const migrationColumns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("_prisma_migrations")',
  )
  if (migrationColumns.some((column) => column.name === 'migration_name')) {
    const migrationName = '20261009143000_product_catalogue_images'
    const appliedMigrations = await db.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT "id" FROM "_prisma_migrations" WHERE "migration_name" = ? AND "rolled_back_at" IS NULL',
      migrationName,
    )
    if (appliedMigrations.length === 0) {
      await db.$executeRaw`
        INSERT INTO "_prisma_migrations"
          ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count")
        VALUES
          (
            'product-catalogue-images-bootstrap',
            '7b3867744c10bf2818ca0a1cb230b5171c87977e61cf963437d7c4787c5730ef',
            CURRENT_TIMESTAMP,
            ${migrationName},
            CURRENT_TIMESTAMP,
            1
          )
      `
    }
  }
}

async function ensureStockMovementCostSchema(db: PrismaClient = prisma) {
  const columns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("StockMovement")',
  )
  if (!columns.some((column) => column.name === 'unitCost')) {
    await db.$executeRawUnsafe('ALTER TABLE "StockMovement" ADD COLUMN "unitCost" DECIMAL')
  }
  if (!columns.some((column) => column.name === 'weight')) {
    await db.$executeRawUnsafe('ALTER TABLE "StockMovement" ADD COLUMN "weight" DECIMAL')
  }

  const migrationColumns = await db.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("_prisma_migrations")',
  )
  if (migrationColumns.some((column) => column.name === 'migration_name')) {
    const migrationName = '20261009144000_stock_movement_unit_cost'
    const appliedMigrations = await db.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT "id" FROM "_prisma_migrations" WHERE "migration_name" = ? AND "rolled_back_at" IS NULL',
      migrationName,
    )
    if (appliedMigrations.length === 0) {
      await db.$executeRaw`
        INSERT INTO "_prisma_migrations"
          ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count")
        VALUES
          (
            'stock-movement-unit-cost-bootstrap',
            '531f43f5bf36d6cfe81894ed63d16405557edad5234c2374fd6981aa19be2b32',
            CURRENT_TIMESTAMP,
            ${migrationName},
            CURRENT_TIMESTAMP,
            1
          )
      `
    }
  }
}

async function ensureCoreSchemas(db: PrismaClient) {
  await ensureSupplierLedgerSchema(db)
  await ensureCustomerCreditSchema(db)
  await ensureProductImageSchema(db)
  await ensureStockMovementCostSchema(db)
  await ensureOperationsSchema(db)
}

async function getCustomerBalance(customerId: string) {
  const transactions = await prisma.customerTransaction.findMany({
    where: { customerId },
    select: { type: true, amount: true },
  })

  return Number(
    transactions
      .reduce(
        (balance, transaction) =>
          balance + Number(transaction.amount) * (transaction.type === 'bill' ? 1 : -1),
        0,
      )
      .toFixed(2),
  )
}

function serializeSupplierTransaction(transaction: {
  id: string
  supplierId: string
  type: string
  reference: string
  description: string
  baseWeight: unknown
  purity: string
  pureGoldWeight: unknown
  labourRate: unknown
  labourWeight: unknown
  otherTaxRate: unknown
  otherTaxWeight: unknown
  totalWeight: unknown
  createdAt: Date
  supplier?: { name: string }
}) {
  return {
    id: transaction.id,
    supplierId: transaction.supplierId,
    supplierName: transaction.supplier?.name ?? '',
    type: transaction.type,
    reference: transaction.reference,
    description: transaction.description,
    baseWeight: Number(transaction.baseWeight),
    purity: transaction.purity,
    pureGoldWeight: Number(transaction.pureGoldWeight),
    labourRate: Number(transaction.labourRate),
    labourWeight: Number(transaction.labourWeight),
    otherTaxRate: Number(transaction.otherTaxRate),
    otherTaxWeight: Number(transaction.otherTaxWeight),
    totalWeight: Number(transaction.totalWeight),
    createdAt: transaction.createdAt.toISOString(),
  }
}

app.get('/health', async () => ({
  ok: true,
  service: 'tijori-api',
  timestamp: new Date().toISOString(),
}))

const branchSchema = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().min(1).max(20).regex(/^[a-zA-Z0-9_-]+$/),
})

app.get('/api/branches', async () => {
  const branches = await prisma.branch.findMany({ orderBy: { name: 'asc' } })
  return { branches, count: branches.length }
})

app.post('/api/branches', async (request, reply) => {
  const body = branchSchema.parse(request.body)
  const code = body.code.toUpperCase()
  const existing = await prisma.branch.findUnique({ where: { code } })
  if (existing) {
    return reply.code(409).send({ ok: false, message: 'A branch with this code already exists.' })
  }

  const branch = await prisma.branch.create({ data: { ...body, code } })
  return { ok: true, branch }
})

app.put('/api/branches/:id', async (request, reply) => {
  const { id } = request.params as { id: string }
  const body = branchSchema.partial().parse(request.body)
  const existing = await prisma.branch.findUnique({ where: { id } })
  if (!existing) {
    return reply.code(404).send({ ok: false, message: 'Branch not found.' })
  }

  const code = body.code?.toUpperCase()
  if (code && code !== existing.code) {
    const duplicate = await prisma.branch.findUnique({ where: { code } })
    if (duplicate) {
      return reply.code(409).send({ ok: false, message: 'A branch with this code already exists.' })
    }
  }

  const branch = await prisma.branch.update({
    where: { id },
    data: { ...body, ...(code ? { code } : {}) },
  })
  return { ok: true, branch }
})

app.get('/api/products', async () => {
  const products = await prisma.product.findMany({ orderBy: { name: 'asc' } })

  return {
    products: products.map(serializeProduct),
    count: products.length,
  }
})

app.post('/api/products', async (request, reply) => {
  const body = productSchema.parse(request.body)
  // Keep the product row so past sale and stock movement records stay linked.
  // Reusing its SKU restores the same catalogue item after it sells out.
  const existingProduct = await prisma.product.findUnique({ where: { sku: body.sku } })
  if (existingProduct && existingProduct.stock > 0) {
    return reply.code(409).send({ ok: false, message: 'A product with this SKU is already in inventory. Edit it to change its details.' })
  }
  const product = existingProduct
    ? await prisma.product.update({
      where: { id: existingProduct.id },
      data: {
        ...body,
        barcode: body.barcode || null,
        imageUrl: body.imageUrl ?? null,
      },
    })
    : await prisma.product.create({
    data: {
      ...body,
      barcode: body.barcode || null,
      imageUrl: body.imageUrl ?? null,
    },
  })
  return { ok: true, product: serializeProduct(product) }
})

app.put('/api/products/:id', async (request, reply) => {
  const { id } = request.params as { id: string }
  const body = productSchema.parse(request.body)
  const existingProduct = await prisma.product.findUnique({ where: { id } })
  if (!existingProduct) {
    return reply.code(404).send({ ok: false, message: 'Product not found' })
  }

  const product = await prisma.product.update({
    where: { id },
    data: {
      ...body,
      barcode: body.barcode || null,
      imageUrl: body.imageUrl ?? null,
    },
  })
  return { ok: true, product: serializeProduct(product) }
})

app.get('/api/products/:sku', async (request) => {
  const { sku } = request.params as { sku: string }
  const product = await prisma.product.findFirst({ where: { sku } })

  if (!product) {
    return { ok: false, message: 'Product not found' }
  }

  return {
    ok: true,
    product: serializeProduct(product),
  }
})

app.get('/api/stock-movements', async () => {
  const movements = await prisma.stockMovement.findMany({
    take: 20,
    orderBy: { createdAt: 'desc' },
    include: { product: true },
  })

  return {
    movements: movements.map((movement) => ({
      id: movement.id,
      productId: movement.productId,
      productName: movement.product?.name ?? 'Unknown product',
      direction: movement.direction as 'in' | 'out',
      quantity: movement.quantity,
      reason: movement.reason,
      reference: movement.reference ?? 'manual-adjustment',
      createdAt: movement.createdAt.toISOString(),
    })),
    count: movements.length,
  }
})

app.get('/api/suppliers', async () => {
  const supplierRecords = await prisma.supplier.findMany({ orderBy: { name: 'asc' } })
  const transactions = await prisma.supplierTransaction.findMany({
    select: { supplierId: true, type: true, totalWeight: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  })
  const balances = new Map<string, number>()
  const lastBills = new Map<string, string>()

  for (const transaction of transactions) {
    const sign = transaction.type === 'payment' ? -1 : 1
    balances.set(
      transaction.supplierId,
      Number(((balances.get(transaction.supplierId) ?? 0) + Number(transaction.totalWeight) * sign).toFixed(3)),
    )
    if (transaction.type === 'bill' && !lastBills.has(transaction.supplierId)) {
      lastBills.set(transaction.supplierId, transaction.createdAt.toISOString())
    }
  }

  return {
    suppliers: supplierRecords.map((supplier) => ({
      id: supplier.id,
      name: supplier.name,
      company: supplier.company,
      phone: supplier.phone ?? '',
      email: supplier.email ?? '',
      outstanding: balances.get(supplier.id) ?? 0,
      lastOrderAt: lastBills.get(supplier.id) ?? supplier.createdAt.toISOString(),
    })),
    count: supplierRecords.length,
  }
})

app.post('/api/suppliers', async (request) => {
  const body = z.object({
    name: z.string().min(1),
    company: z.string().min(1),
    phone: z.string().min(1),
    email: z.string().default(''),
  }).parse(request.body)

  const supplier = await prisma.supplier.create({ data: body })
  return {
    ok: true,
    supplier: {
      ...supplier,
      phone: supplier.phone ?? '',
      email: supplier.email ?? '',
      outstanding: 0,
      lastOrderAt: supplier.createdAt.toISOString(),
    },
  }
})

app.put('/api/suppliers/:id', async (request, reply) => {
  const { id } = request.params as { id: string }
  const body = z.object({
    name: z.string().min(1).optional(),
    company: z.string().min(1).optional(),
    phone: z.string().min(1).optional(),
    email: z.string().optional(),
  }).parse(request.body)

  const exists = await prisma.supplier.findUnique({ where: { id } })
  if (!exists) {
    return reply.code(404).send({ ok: false, message: 'Supplier not found' })
  }

  const supplier = await prisma.supplier.update({ where: { id }, data: body })
  return {
    ok: true,
    supplier: {
      ...supplier,
      phone: supplier.phone ?? '',
      email: supplier.email ?? '',
      outstanding: await getSupplierBalance(id),
      lastOrderAt: supplier.updatedAt.toISOString(),
    },
  }
})

app.get('/api/supplier-transactions', async () => {
  const transactions = await prisma.supplierTransaction.findMany({
    include: { supplier: { select: { name: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
  })

  return {
    transactions: transactions.map(serializeSupplierTransaction),
    count: transactions.length,
  }
})

app.post('/api/suppliers/:id/transactions', async (request, reply) => {
  const { id: supplierId } = request.params as { id: string }
  const body = z.object({
    type: z.enum(['bill', 'payment']),
    reference: z.string().trim().max(80).default(''),
    description: z.string().trim().max(240).default(''),
    baseWeight: z.number().finite().positive(),
    purity: z.string().trim().min(1).max(24).default('24K'),
    labourRate: z.number().finite().min(0).max(100).default(0),
    otherTaxRate: z.number().finite().min(0).max(100).default(0),
  }).parse(request.body)

  const supplier = await prisma.supplier.findUnique({ where: { id: supplierId } })
  if (!supplier) {
    return reply.code(404).send({ ok: false, message: 'Supplier not found' })
  }

  if (body.type === 'payment' && (body.labourRate > 0 || body.otherTaxRate > 0)) {
    return reply.code(400).send({ ok: false, message: 'Gold payments cannot include bill charges' })
  }

  const purity = body.type === 'bill' ? body.purity : '24K'
  let pureGoldWeight: number
  try {
    pureGoldWeight = Number(calculatePureGoldWeight(body.baseWeight, purity).toFixed(3))
  } catch {
    return reply.code(400).send({
      ok: false,
      message: 'Enter purity as karat (18K–24K) or fineness (for example, 916).',
    })
  }
  const labourWeight =
    body.type === 'bill' ? Number(((pureGoldWeight * body.labourRate) / 100).toFixed(3)) : 0
  const otherTaxWeight =
    body.type === 'bill' ? Number(((pureGoldWeight * body.otherTaxRate) / 100).toFixed(3)) : 0
  const totalWeight = Number((pureGoldWeight + labourWeight + otherTaxWeight).toFixed(3))
  const transaction = await prisma.supplierTransaction.create({
    data: {
      supplierId,
      type: body.type,
      reference: body.reference || `${body.type === 'bill' ? 'SB' : 'SP'}-${Date.now().toString().slice(-6)}`,
      description: body.description,
      baseWeight: body.baseWeight,
      purity,
      pureGoldWeight,
      labourRate: body.type === 'bill' ? body.labourRate : 0,
      labourWeight,
      otherTaxRate: body.type === 'bill' ? body.otherTaxRate : 0,
      otherTaxWeight,
      totalWeight,
    },
    include: { supplier: { select: { name: true } } },
  })

  return {
    ok: true,
    transaction: serializeSupplierTransaction(transaction),
    supplierBalance: await getSupplierBalance(supplierId),
  }
})

app.get('/api/customers', async () => {
  const customerRecords = await prisma.customer.findMany({ orderBy: { name: 'asc' } })
  const transactions = await prisma.customerTransaction.findMany({
    select: { customerId: true, type: true, amount: true },
  })
  const balances = new Map<string, number>()
  for (const transaction of transactions) {
    balances.set(
      transaction.customerId,
      (balances.get(transaction.customerId) ?? 0) +
        Number(transaction.amount) * (transaction.type === 'bill' ? 1 : -1),
    )
  }

  return {
    customers: customerRecords.map((customer) => ({
      id: customer.id,
      name: customer.name,
      phone: customer.phone ?? '',
      email: customer.email ?? '',
      tier: customer.tier as 'Walk-in customer' | 'Relative' | 'Regular' | 'Retail' | 'VIP' | 'Dealer' | 'Wholesale',
      creditBalance: Number((balances.get(customer.id) ?? 0).toFixed(2)),
      lastVisit: customer.updatedAt.toISOString(),
    })),
    count: customerRecords.length,
  }
})

app.post('/api/customers', async (request) => {
  const body = z.object({
    name: z.string().min(1),
    phone: z.string().min(1),
    email: z.string().default(''),
    tier: z.enum(['Walk-in customer', 'Relative', 'Regular', 'Retail', 'VIP', 'Dealer', 'Wholesale']).default('Retail'),
    advanceAmount: z.number().finite().nonnegative().default(0),
  }).parse(request.body)

  const customer = await prisma.$transaction(async (tx) => {
    const created = await tx.customer.create({ data: {
      name: body.name, phone: body.phone, email: body.email, tier: body.tier,
    } })
    if (body.advanceAmount > 0) {
      await tx.customerTransaction.create({ data: {
        customerId: created.id, type: 'advance', amount: Number(body.advanceAmount.toFixed(2)),
        reference: `ADV-${Date.now().toString().slice(-6)}`, description: 'Advance received when customer was added',
      } })
    }
    return created
  })
  const initialAdvance = Number(body.advanceAmount.toFixed(2))
  const initialTransaction = initialAdvance > 0 ? await prisma.customerTransaction.findFirst({
    where: { customerId: customer.id, type: 'advance' }, orderBy: { createdAt: 'desc' },
    include: { customer: { select: { name: true } } },
  }) : null
  return {
    ok: true,
    customer: {
      id: customer.id,
      name: customer.name,
      phone: customer.phone ?? '',
      email: customer.email ?? '',
      tier: customer.tier,
      creditBalance: -initialAdvance,
      lastVisit: customer.updatedAt.toISOString(),
    },
    transaction: initialTransaction ? {
      id: initialTransaction.id, customerId: initialTransaction.customerId,
      customerName: initialTransaction.customer.name, type: 'advance',
      reference: initialTransaction.reference, description: initialTransaction.description,
      amount: Number(initialTransaction.amount), createdAt: initialTransaction.createdAt.toISOString(),
    } : undefined,
  }
})

app.put('/api/customers/:id', async (request, reply) => {
  const { id } = request.params as { id: string }
  const body = z.object({
    name: z.string().min(1).optional(),
    phone: z.string().min(1).optional(),
    email: z.string().optional(),
    tier: z.enum(['Walk-in customer', 'Relative', 'Regular', 'Retail', 'VIP', 'Dealer', 'Wholesale']).optional(),
  }).parse(request.body)

  const exists = await prisma.customer.findUnique({ where: { id } })
  if (!exists) {
    return reply.code(404).send({ ok: false, message: 'Customer not found' })
  }

  const customer = await prisma.customer.update({ where: { id }, data: body })
  return {
    ok: true,
    customer: {
      id: customer.id,
      name: customer.name,
      phone: customer.phone ?? '',
      email: customer.email ?? '',
      tier: customer.tier as 'Walk-in customer' | 'Relative' | 'Regular' | 'Retail' | 'VIP' | 'Dealer' | 'Wholesale',
      creditBalance: await getCustomerBalance(id),
      lastVisit: customer.updatedAt.toISOString(),
    },
  }
})

app.get('/api/customer-transactions', async () => {
  const transactions = await prisma.customerTransaction.findMany({
    include: { customer: { select: { name: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 200,
  })

  return {
    transactions: transactions.map((transaction) => ({
      id: transaction.id,
      customerId: transaction.customerId,
      customerName: transaction.customer.name,
      type: transaction.type as 'opening' | 'bill' | 'payment' | 'advance',
      reference: transaction.reference,
      description: transaction.description,
      amount: Number(transaction.amount),
      createdAt: transaction.createdAt.toISOString(),
    })),
    count: transactions.length,
  }
})

app.post('/api/customers/:id/transactions', async (request, reply) => {
  const { id: customerId } = request.params as { id: string }
  const body = z.object({
    type: z.enum(['bill', 'payment', 'advance']),
    reference: z.string().trim().max(80).default(''),
    description: z.string().trim().max(240).default(''),
    amount: z.number().positive().finite(),
  }).parse(request.body)

  const customer = await prisma.customer.findUnique({ where: { id: customerId } })
  if (!customer) {
    return reply.code(404).send({ ok: false, message: 'Customer not found' })
  }

  const roundedAmount = Number(body.amount.toFixed(2))
  const transaction = await prisma.$transaction(async (tx) => {
    const previousTransactions = await tx.customerTransaction.findMany({
      where: { customerId },
      select: { type: true, amount: true },
    })
    const balance = previousTransactions.reduce(
      (currentBalance, entry) =>
        currentBalance + Number(entry.amount) * (entry.type === 'bill' ? 1 : -1),
      0,
    )
    const reference = body.reference || `${body.type === 'bill' ? 'CB' : body.type === 'advance' ? 'ADV' : 'CP'}-${Date.now().toString().slice(-6)}`
    const createEntry = (type: 'bill' | 'payment' | 'advance', amount: number, suffix = '') => tx.customerTransaction.create({
      data: { customerId, type, reference: `${reference}${suffix}`, description: body.description, amount },
    })
    if (body.type === 'payment') {
      const applied = Math.min(roundedAmount, Math.max(0, Number(balance.toFixed(2))))
      const excessAdvance = Number((roundedAmount - applied).toFixed(2))
      const entries = []
      if (applied > 0) entries.push(await createEntry('payment', applied, excessAdvance > 0 ? '-PAY' : ''))
      if (excessAdvance > 0) entries.push(await createEntry('advance', excessAdvance, applied > 0 ? '-ADV' : ''))
      return entries
    }
    return [await createEntry(body.type, roundedAmount)]
  })

  const transactions = await Promise.all(transaction.map(async (entry) => ({
    id: entry.id, customerId: entry.customerId, customerName: customer.name,
    type: entry.type as 'bill' | 'payment' | 'advance', reference: entry.reference,
    description: entry.description, amount: Number(entry.amount), createdAt: entry.createdAt.toISOString(),
  })))

  return {
    ok: true,
    transactions,
    customerBalance: Number((await getCustomerBalance(customerId)).toFixed(2)),
  }
})

app.get('/api/stock-transfers', async () => {
  const movements = await prisma.stockMovement.findMany({
    where: { reason: 'transfer' },
    include: { product: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 12,
  })
  const count = await prisma.stockMovement.count({ where: { reason: 'transfer' } })
  const transfers = movements.map((movement) => {
    const [fromBranch = '', toBranch = ''] = (movement.reference ?? '').split('->')
    return {
      id: `TR-${movement.id.slice(-6).toUpperCase()}`,
      productId: movement.productId,
      productName: movement.product.name,
      fromBranch,
      toBranch,
      quantity: movement.quantity,
      reason: 'Branch restock',
      createdAt: movement.createdAt.toISOString(),
    }
  })
  return {
    transfers,
    count,
  }
})

app.post('/api/stock-transfers', async (request, reply) => {
  const body = z.object({
    productId: z.string().min(1),
    fromBranch: z.string().min(1),
    toBranch: z.string().min(1),
    quantity: z.number().int().positive().default(1),
    reason: z.string().default('Branch restock'),
  }).parse(request.body)

  if (body.fromBranch === body.toBranch) {
    return reply.code(400).send({ ok: false, message: 'Source and destination branch cannot be the same.' })
  }

  const product = await prisma.product.findUnique({ where: { id: body.productId } })
  if (!product) {
    return reply.code(404).send({ ok: false, message: 'Product not found' })
  }

  const transfer = {
    id: `TR-${Date.now().toString().slice(-6)}`,
    productId: product.id,
    productName: product.name,
    fromBranch: body.fromBranch,
    toBranch: body.toBranch,
    quantity: body.quantity,
    reason: body.reason,
    createdAt: new Date().toISOString(),
  }

  await prisma.stockMovement.create({
    data: {
      productId: product.id,
      quantity: body.quantity,
      direction: 'out',
      reason: 'transfer',
      reference: `${transfer.fromBranch}->${transfer.toBranch}`,
    },
  })

  return {
    ok: true,
    transfer,
  }
})

app.get('/api/reports', async () => {
  const sales = await prisma.sale.findMany({ orderBy: { createdAt: 'desc' }, take: 20 })
  const purchases = await prisma.stockMovement.findMany({
    where: { reason: 'purchase' },
    orderBy: { createdAt: 'desc' },
    include: { product: true },
  })
  const supplierTransactions = await prisma.supplierTransaction.findMany({
    select: { supplierId: true, type: true, totalWeight: true },
  })
  const reportSuppliers = await prisma.supplier.findMany({ orderBy: { name: 'asc' } })
  const supplierBalances = new Map<string, number>()

  const totalSales = sales.reduce((sum, sale) => sum + Number(sale.total), 0)
  const totalPurchases = purchases.reduce(
    (sum, purchase) =>
      sum + purchase.quantity * Number(purchase.unitCost ?? purchase.product.costPrice ?? 0),
    0,
  )
  for (const transaction of supplierTransactions) {
    supplierBalances.set(
      transaction.supplierId,
      (supplierBalances.get(transaction.supplierId) ?? 0) +
        Number(transaction.totalWeight) * (transaction.type === 'payment' ? -1 : 1),
    )
  }
  const supplierDues = Array.from(supplierBalances.values()).reduce((sum, balance) => sum + Math.max(0, balance), 0)
  const reportSupplierSummaries = reportSuppliers.map((supplier) => ({
    id: supplier.id,
    name: supplier.name,
    company: supplier.company,
    outstanding: supplierBalances.get(supplier.id) ?? 0,
  }))
  const customerTransactions = await prisma.customerTransaction.findMany({
    select: { customerId: true, type: true, amount: true },
  })
  const reportCustomers = await prisma.customer.findMany({ orderBy: { name: 'asc' } })
  const customerBalances = new Map<string, number>()
  for (const transaction of customerTransactions) {
    customerBalances.set(
      transaction.customerId,
      (customerBalances.get(transaction.customerId) ?? 0) +
        Number(transaction.amount) * (transaction.type === 'bill' ? 1 : -1),
    )
  }
  const customerReceivables = Array.from(customerBalances.values()).reduce(
    (sum, balance) => sum + Math.max(0, balance),
    0,
  )

  return {
    totals: {
      sales: totalSales,
      purchases: totalPurchases,
      supplierDues,
      customerValue: customerReceivables,
    },
    suppliers: reportSupplierSummaries,
    customers: reportCustomers.map((customer) => ({
      id: customer.id,
      name: customer.name,
      tier: customer.tier,
      creditBalance: customerBalances.get(customer.id) ?? 0,
    })),
  }
})

app.get('/api/reports/transactions', async (request, reply) => {
  const { from, to } = z.object({
    from: z.coerce.date(),
    to: z.coerce.date(),
  }).parse(request.query)

  if (from > to) {
    return reply.code(400).send({ ok: false, message: 'Report start date must be before its end date.' })
  }

  const dateRange = { gte: from, lte: to }
  const [sales, movements, supplierEntries, customerEntries] = await Promise.all([
    prisma.sale.findMany({
      where: { createdAt: dateRange },
      orderBy: { createdAt: 'asc' },
      include: {
        customer: true,
        saleItems: { include: { product: true } },
        payments: true,
      },
    }),
    prisma.stockMovement.findMany({
      where: { createdAt: dateRange },
      orderBy: { createdAt: 'asc' },
      include: { product: true },
    }),
    prisma.supplierTransaction.findMany({
      where: { createdAt: dateRange },
      orderBy: { createdAt: 'asc' },
      include: { supplier: true },
    }),
    prisma.customerTransaction.findMany({
      where: { createdAt: dateRange },
      orderBy: { createdAt: 'asc' },
      include: { customer: true },
    }),
  ])

  const records = [
    ...sales.map((sale) => ({
      Date: sale.createdAt.toISOString(),
      Type: 'Sales invoice',
      Reference: sale.invoiceNumber,
      Party: sale.customer?.name ?? 'Walk-in customer',
      Details: sale.saleItems
        .map((item) => `${item.itemName ?? item.product?.name ?? 'Item'} × ${item.quantity}`)
        .join(', '),
      Payment: sale.payments.map((payment) => payment.type).join(', ') || 'Not recorded',
      Amount: Number(sale.total),
      Status: sale.status,
    })),
    ...movements
      .filter((movement) => !['purchase', 'sale', 'transfer'].includes(movement.reason.toLowerCase()))
      .map((movement) => ({
        Date: movement.createdAt.toISOString(),
        Type: movement.direction === 'in' ? 'Stock adjustment in' : 'Stock adjustment out',
        Reference: movement.reference ?? 'manual-adjustment',
        Party: movement.product.name,
        Details: `${movement.reason} · ${movement.quantity} units`,
        Quantity: movement.quantity,
      })),
    ...movements
      .filter((movement) => movement.reason.toLowerCase() === 'purchase')
      .map((movement) => ({
        Date: movement.createdAt.toISOString(),
        Type: 'Purchase',
        Reference: movement.reference ?? 'PO-N/A',
        Party: movement.product.name,
        Details: `${movement.quantity} units`,
        Quantity: movement.quantity,
        'Unit cost': Number(movement.unitCost ?? movement.product.costPrice ?? 0),
        Amount: movement.quantity * Number(movement.unitCost ?? movement.product.costPrice ?? 0),
      })),
    ...movements
      .filter((movement) => movement.reason.toLowerCase() === 'transfer')
      .map((movement) => ({
        Date: movement.createdAt.toISOString(),
        Type: 'Stock transfer',
        Reference: movement.reference ?? 'transfer',
        Party: movement.product.name,
        Details: `${movement.quantity} units · ${movement.reference ?? 'Branch transfer'}`,
        Quantity: movement.quantity,
      })),
    ...supplierEntries.map((transaction) => ({
      Date: transaction.createdAt.toISOString(),
      Type: `Supplier ${transaction.type}`,
      Reference: transaction.reference,
      Party: transaction.supplier.name,
      Details: transaction.description || '—',
      'Supplier item weight (g)': Number(transaction.baseWeight),
      'Purity': transaction.purity,
      'Pure gold weight (g)': Number(transaction.pureGoldWeight),
      'Labour rate (%)': Number(transaction.labourRate),
      'Labour weight (g)': Number(transaction.labourWeight),
      'Other tax rate (%)': Number(transaction.otherTaxRate),
      'Other tax weight (g)': Number(transaction.otherTaxWeight),
      'Total gold weight (g)': Number(transaction.totalWeight),
      'Balance effect (g)': transaction.type === 'payment'
        ? -Number(transaction.totalWeight)
        : Number(transaction.totalWeight),
    })),
    ...customerEntries.map((transaction) => ({
      Date: transaction.createdAt.toISOString(),
      Type: `Customer ${transaction.type}`,
      Reference: transaction.reference,
      Party: transaction.customer.name,
      Details: transaction.description || '—',
      Amount: Number(transaction.amount),
      'Account effect': transaction.type === 'bill'
        ? Number(transaction.amount)
        : -Number(transaction.amount),
    })),
  ].sort((left, right) => new Date(left.Date).getTime() - new Date(right.Date).getTime())

  return { ok: true, from: from.toISOString(), to: to.toISOString(), count: records.length, records }
})

app.post('/api/stock-adjustments', async (request, reply) => {
  const body = z.object({
    productId: z.string(),
    quantity: z.number().int().min(1),
    direction: z.enum(['in', 'out']),
    reason: z.string().default('manual-adjustment'),
    reference: z.string().optional(),
  }).parse(request.body)

  const product = await prisma.product.findUnique({ where: { id: body.productId } })
  if (!product) {
    return reply.code(404).send({ ok: false, message: 'Product not found' })
  }

  if (body.direction === 'out' && product.stock < body.quantity) {
    return reply.code(409).send({ ok: false, message: 'Insufficient stock for this adjustment' })
  }

  const nextStock = body.direction === 'in' ? product.stock + body.quantity : product.stock - body.quantity

  const updatedProduct = await prisma.product.update({
    where: { id: product.id },
    data: { stock: nextStock },
  })

  const movement = await prisma.stockMovement.create({
    data: {
      productId: product.id,
      quantity: body.quantity,
      direction: body.direction,
      reason: body.reason,
      reference: body.reference ?? 'manual-adjustment',
    },
  })

  return {
    ok: true,
    productId: product.id,
    remainingStock: updatedProduct.stock,
    movement: {
      id: movement.id,
      productId: movement.productId,
      productName: product.name,
      direction: movement.direction as 'in' | 'out',
      quantity: movement.quantity,
      reason: movement.reason,
      reference: movement.reference ?? 'manual-adjustment',
      createdAt: movement.createdAt.toISOString(),
    },
  }
})

app.get('/api/purchases', async () => {
  const movements = await prisma.stockMovement.findMany({ where: { reason: 'purchase' }, include: { product: true }, orderBy: { createdAt: 'desc' }, take: 20 })
  return {
    purchases: movements.map((m) => {
      let meta: { seller?: string; invoiceNumber?: string } = {}
      try { meta = JSON.parse(m.reference ?? '{}') } catch { meta = { invoiceNumber: m.reference ?? 'PUR-N/A' } }
      return { id: m.id, productId: m.productId, productName: m.product.name, supplier: meta.seller || 'Customer',
        invoiceNumber: meta.invoiceNumber || 'PUR-N/A', quantity: m.quantity, unitWeight: Number(m.weight ?? 0) / m.quantity,
        unitCost: Number(m.unitCost ?? 0), totalAmount: Number(m.unitCost ?? 0) * m.quantity,
        createdAt: m.createdAt.toISOString() }
    }),
    count: movements.length,
  }
})

app.post('/api/purchases', async (request) => {
  const body = z.object({
    productName: z.string().min(1), category: z.string().default('Other'), metal: z.string().default('Gold'),
    purity: z.string().default('22K'), grossWeight: z.number().finite().nonnegative().default(0),
    netWeight: z.number().finite().nonnegative().default(0), seller: z.string().default(''),
    invoiceNumber: z.string().default(''),
    quantity: z.number().int().positive().default(1),
    unitWeight: z.number().finite().nonnegative().default(0),
    amountPaid: z.number().finite().nonnegative().default(0),
    notes: z.string().optional(),
  }).parse(request.body)

  const totalUnitCost = body.amountPaid / body.quantity
  const product = await prisma.product.create({
    data: { sku: `CUS-${Date.now()}-${Math.floor(Math.random() * 10000)}`, name: body.productName,
      category: body.category, metal: body.metal, purity: body.purity, grossWeight: body.grossWeight,
      netMetalWeight: body.netWeight, sellPrice: totalUnitCost, costPrice: totalUnitCost, stock: body.quantity },
  })

  const movement = await prisma.stockMovement.create({
    data: {
      productId: product.id,
      quantity: body.quantity,
      unitCost: totalUnitCost,
      direction: 'in',
      reason: 'purchase',
      reference: JSON.stringify({ seller: body.seller, invoiceNumber: body.invoiceNumber || `PUR-${Date.now()}` }),
    },
  })

  await prisma.$executeRaw`UPDATE "StockMovement" SET "weight" = ${body.unitWeight * body.quantity} WHERE "id" = ${movement.id}`

  return {
    ok: true,
    purchase: {
      id: movement.id,
      productId: product.id,
      productName: product.name,
      supplier: body.seller || 'Customer',
      invoiceNumber: body.invoiceNumber || `PUR-${Date.now()}`,
      quantity: body.quantity,
      unitWeight: body.unitWeight,
      unitCost: totalUnitCost,
      totalAmount: totalUnitCost * body.quantity,
      createdAt: movement.createdAt.toISOString(),
      remainingStock: product.stock,
    },
  }
})

app.post('/api/quick-bill/quote', async (request, reply) => {
  const body = quoteSchema.parse(request.body)
  const product = await prisma.product.findUnique({ where: { id: body.productId } })

  if (!product) {
    return reply.code(404).send({ ok: false, message: 'Product not found' })
  }

  const pureGoldWeight =
    calculatePureGoldWeight(Number(product.netMetalWeight ?? 0), product.purity ?? '916') * body.quantity
  const discount = Math.min(body.discount, (pureGoldWeight / 10) * body.goldRatePer10g)
  const discountedWeight = pureGoldWeight - (discount / body.goldRatePer10g) * 10
  const breakdown = calculateGoldBill({
    pureGoldWeight: discountedWeight,
    goldRatePer10g: body.goldRatePer10g,
    labourRate: normaliseLabourRate(body.labourRate ?? body.taxRate ?? 0.036),
    otherTaxRate: normaliseLabourRate(body.otherTaxRate),
  })

  return {
    ok: true,
    product: {
      id: product.id,
      sku: product.sku,
      barcode: product.barcode ?? '',
      name: product.name,
      category: product.category,
      metal: product.metal ?? 'Gold',
      purity: product.purity ?? '916',
      grossWeight: Number(product.grossWeight ?? 0),
      netMetalWeight: Number(product.netMetalWeight ?? 0),
      makingCharges: Number(product.makingCharge ?? 0),
      stoneValue: 0,
      otherCharges: 0,
      sellPrice: Number(product.sellPrice),
      stock: product.stock,
    },
    branchId: body.branchId,
    quote: {
      ...breakdown,
      productPureGoldWeight: pureGoldWeight,
      currency: 'INR',
      totalAmount: breakdown.total,
    },
  }
})

app.post('/api/quick-bill/complete', async (request, reply) => {
  const body = z.object({
    items: z.array(
      z.object({
        productId: z.string(),
        quickSell: z.boolean().optional(),
        name: z.string().optional(),
        sku: z.string().optional(),
        grossWeight: z.number().finite().nonnegative().optional(),
        netWeight: z.number().finite().nonnegative().optional(),
        purity: z.string().optional(),
        description: z.string().optional(),
        quantity: z.number().int().positive().default(1),
        pureGoldWeight: z.number().finite().nonnegative().optional(),
        discount: z.number().min(0).default(0),
        goldRatePer10g: z.number().positive().optional(),
        labourRate: z.number().min(0).max(1).optional(),
        otherTaxRate: z.number().min(0).max(1).optional(),
        taxRate: z.number().min(0).max(1).optional(),
      }),
    ).min(1),
    goldRatePer10g: z.number().positive(),
    customerName: z.string().default('Walk-in customer'),
    paymentMode: z.enum(['Cash', 'UPI', 'Card', 'Bank transfer']).default('UPI'),
    branchId: z.string().optional(),
  }).parse(request.body)

  const validatedProducts = await Promise.all(
    body.items.map(async (item) => {
      if (item.quickSell) {
        if (!item.name?.trim() || !item.grossWeight || !item.netWeight || item.netWeight > item.grossWeight || !item.purity?.trim()) return { invalidQuickSell: true }
        return { quickSell: true, item }
      }
      const product = await prisma.product.findUnique({ where: { id: item.productId } })
      if (!product) {
        return { notFound: true, productId: item.productId }
      }

      if (product.stock < item.quantity) {
        return { insufficient: true, productId: item.productId, productName: product.name }
      }

      return { product, item }
    }),
  )

  const missingProduct = validatedProducts.find((entry) => 'notFound' in entry)
  if (missingProduct) {
    return reply.code(404).send({ ok: false, message: 'Product not found' })
  }

  if (validatedProducts.some((entry) => 'invalidQuickSell' in entry)) {
    return reply.code(400).send({ ok: false, message: 'Quick sell items need a name, valid gross and net weights, and purity.' })
  }

  const insufficientStock = validatedProducts.find((entry) => 'insufficient' in entry)
  if (insufficientStock) {
    return reply.code(409).send({
      ok: false,
      message: `Insufficient stock for ${('productName' in insufficientStock && insufficientStock.productName) || 'selected product'}`,
    })
  }

  const invoiceId = `TIN-${Date.now().toString().slice(-6)}`
  const lineItems = [] as Array<{
    productId: string
    name: string
    sku: string
    quantity: number
    pureGoldWeight: number
    unitPrice: number
    lineSubtotal: number
    lineTax: number
    linePureGoldWeight: number
    lineBillableWeight: number
    lineLabourWeight: number
    lineOtherTaxWeight: number
    lineLabourCharges: number
    lineOtherTax: number
    lineTotal: number
    goldRatePer10g: number
    discount: number
    labourRate: number
    otherTaxRate: number
  }>
  const remainingStockByProduct = new Map<string, number>()

  for (const entry of validatedProducts) {
    if ('quickSell' in entry) {
      const { item } = entry as { item: any }
      const pureGoldWeight = calculatePureGoldWeight(item.netWeight, item.purity)
      const linePureGoldWeight = pureGoldWeight * item.quantity
      const itemGoldRate = item.goldRatePer10g ?? body.goldRatePer10g
      const fullSubtotal = (linePureGoldWeight / 10) * itemGoldRate
      const discount = Math.min(item.discount, fullSubtotal)
      const discountedWeight = itemGoldRate > 0 ? linePureGoldWeight - (discount / itemGoldRate) * 10 : linePureGoldWeight
      const quote = calculateGoldBill({
        pureGoldWeight: discountedWeight,
        goldRatePer10g: itemGoldRate,
        labourRate: normaliseLabourRate(item.labourRate ?? 0),
        otherTaxRate: normaliseLabourRate(item.otherTaxRate),
      })
      const lineTax = quote.labourCharges + quote.otherTax
      lineItems.push({
        productId: '', name: item.name.trim(),
        sku: [item.sku ?? 'Quick sell', item.description?.trim(), `${item.grossWeight} g gross`, `${item.netWeight} g net`, `${item.purity} purity`].filter(Boolean).join(' · '), quantity: item.quantity,
        pureGoldWeight, unitPrice: quote.total / item.quantity, lineSubtotal: quote.subtotal, lineTax,
        linePureGoldWeight, lineBillableWeight: quote.billableWeight, lineLabourWeight: quote.labourWeight, lineOtherTaxWeight: quote.otherTaxWeight,
        lineLabourCharges: quote.labourCharges, lineOtherTax: quote.otherTax, lineTotal: quote.total, goldRatePer10g: itemGoldRate,
        discount, labourRate: normaliseLabourRate(item.labourRate), otherTaxRate: normaliseLabourRate(item.otherTaxRate),
      })
      continue
    }
    if (!('product' in entry)) continue
    const { product, item } = entry as { product: any; item: any }
    const pureGoldWeight = item.pureGoldWeight ?? calculatePureGoldWeight(
      Number(product.netMetalWeight ?? 0),
      product.purity ?? '916',
    )
    const linePureGoldWeight = pureGoldWeight * item.quantity
    const itemGoldRate = item.goldRatePer10g ?? body.goldRatePer10g
    const fullSubtotal = (linePureGoldWeight / 10) * itemGoldRate
    const discount = Math.min(item.discount, fullSubtotal)
    const discountedWeight = linePureGoldWeight - (discount / itemGoldRate) * 10
    const quote = calculateGoldBill({
      pureGoldWeight: discountedWeight,
      goldRatePer10g: itemGoldRate,
      labourRate: normaliseLabourRate(item.labourRate ?? item.taxRate ?? 0.036),
      otherTaxRate: normaliseLabourRate(item.otherTaxRate),
    })
    const lineSubtotal = quote.subtotal
    const lineLabourCharges = quote.labourCharges
    const lineOtherTax = quote.otherTax
    const lineTax = lineLabourCharges + lineOtherTax

    const updatedStock = product.stock - item.quantity
    remainingStockByProduct.set(product.id, updatedStock)

    lineItems.push({
      productId: product.id,
      name: product.name,
      sku: product.sku,
      quantity: item.quantity,
      pureGoldWeight,
      unitPrice: lineSubtotal / item.quantity,
      lineSubtotal,
      lineTax,
      linePureGoldWeight,
      lineBillableWeight: quote.billableWeight,
      lineLabourWeight: quote.labourWeight,
      lineOtherTaxWeight: quote.otherTaxWeight,
      lineLabourCharges,
      lineOtherTax,
      lineTotal: quote.total,
      goldRatePer10g: itemGoldRate,
      discount,
      labourRate: normaliseLabourRate(item.labourRate ?? item.taxRate ?? 0.036),
      otherTaxRate: normaliseLabourRate(item.otherTaxRate),
    })

    await prisma.product.update({
      where: { id: product.id },
      data: { stock: updatedStock },
    })

    await prisma.stockMovement.create({
      data: {
        productId: product.id,
        quantity: item.quantity,
        direction: 'out',
        reason: 'sale',
        reference: invoiceId,
      },
    })
  }

  const subtotal = lineItems.reduce((sum, item) => sum + item.lineSubtotal, 0)
  const pureGoldWeight = lineItems.reduce((sum, item) => sum + item.linePureGoldWeight, 0)
  const labourWeight = lineItems.reduce((sum, item) => sum + item.lineLabourWeight, 0)
  const otherTaxWeight = lineItems.reduce((sum, item) => sum + item.lineOtherTaxWeight, 0)
  const billableWeight = lineItems.reduce((sum, item) => sum + item.lineBillableWeight, 0)
  const labourCharges = lineItems.reduce((sum, item) => sum + item.lineLabourCharges, 0)
  const otherTax = lineItems.reduce((sum, item) => sum + item.lineOtherTax, 0)
  const tax = labourCharges + otherTax
  const total = lineItems.reduce((sum, item) => sum + item.lineTotal, 0)

  await prisma.sale.create({
    data: {
      invoiceNumber: invoiceId,
      subtotal,
      tax,
      total,
      status: 'paid',
      saleItems: {
        create: lineItems.map((item) => ({
          ...(item.productId ? { productId: item.productId } : { itemName: item.name, itemSku: item.sku }),
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discount: item.discount,
          taxSnapshot: item.lineTax / item.quantity,
        })),
      },
    },
  })

  return {
    ok: true,
    invoiceId,
    customerName: body.customerName,
    paymentMode: body.paymentMode,
    goldRatePer10g: body.goldRatePer10g,
    subtotal,
    tax,
    pureGoldWeight,
    labourWeight,
    otherTaxWeight,
    billableWeight,
    labourCharges,
    otherTax,
    total,
    items: lineItems,
    remainingStockByProduct: Object.fromEntries(remainingStockByProduct.entries()),
  }
})

const start = async () => {
  if (isDesktopMode && desktopPrisma) {
    await ensureCoreSchemas(desktopPrisma)
  } else if (authStore) {
    await authStore.seedDevAdminFromEnv()
  }
  const port = Number(process.env.PORT ?? 4000)
  const host = (process.env.HOST ?? '0.0.0.0').trim().replace(/^\[(.*)\]$/, '$1')
  await app.listen({ port, host })
  console.log(`Tijori ${isDesktopMode ? 'desktop' : 'web'} API listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`)
  if (!isDesktopMode) {
    console.log(`Data directory: ${dataDir}`)
  } else {
    desktopSync?.start()
  }
}

const shutdown = async () => {
  try {
    desktopSync?.stop()
    syncHub.closeAll()
    await app.close()
    await tenantDb?.closeAll()
    await desktopPrisma?.$disconnect()
    authStore?.close()
  } finally {
    process.exit(0)
  }
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)

start().catch((error) => {
  console.error('Failed to start Tijori API', error)
  process.exit(1)
})
