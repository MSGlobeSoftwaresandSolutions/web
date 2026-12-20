import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import Fastify from 'fastify'
import { PrismaClient } from '@prisma/client'
import { registerOperationsRoutes, addCalendarMonths, indiaDate } from '../apps/api/dist/operations.js'
import { ensureOperationsSchema, operationsMigrationSql } from '../apps/api/dist/operations-schema.js'

// All writes are confined to these temporary files. No running server or application profile is used.
const root = resolve(import.meta.dirname, '..')
const DAY = 86_400_000
let directory, url, prisma, app, customer, branch, seedProduct
const date = value => value.toISOString().slice(0, 10)
const ago = days => new Date(Date.now() - days * DAY)
const offsetDate = days => date(new Date(new Date(`${indiaDate()}T00:00:00Z`).getTime() + days * DAY))
const calendar = value => new Date(`${value}T00:00:00Z`)
const createApp = () => {
  const instance = Fastify()
  registerOperationsRoutes(instance, prisma)
  return instance
}
async function request(method, path, body, expected = 200) {
  const response = await app.inject({ method, url: path, ...(body === undefined ? {} : { payload: body }) })
  assert.equal(response.statusCode, expected, `${method} ${path}: ${response.body}`)
  const result = response.json()
  if (expected >= 400) assert.ok(result.message, 'Business and validation errors have a readable message')
  return result
}
const orderBody = (overrides = {}) => ({ kind: 'order', customerId: customer.id, description: 'Custom gold bangle', deliveryDate: offsetDate(7), estimate: 5000, metal: 'Gold', purity: '22K', notes: '', ...overrides })
const schemeBody = (overrides = {}) => ({ customerId: customer.id, name: 'Monthly gold savings', monthlyAmount: 100, months: 2, bonusAmount: 25, startDate: offsetDate(-100), ...overrides })

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'tijori-operations-test-'))
  url = `file:${join(directory, 'upgrade.db').replaceAll('\\', '/')}`
  prisma = new PrismaClient({ datasources: { db: { url } } })
  // Construct the previous desktop schema by replaying only its committed migrations.
  const migrations = (await readdir(join(root, 'prisma/migrations'))).filter(name => /^\d/.test(name) && name !== '20261014120000_workshop_savings_schemes').sort()
  for (const migration of migrations) {
    const sql = await readFile(join(root, 'prisma/migrations', migration, 'migration.sql'), 'utf8')
    for (const statement of sql.split(';').map(value => value.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(statement)
  }
  // This pre-existing column is upgraded by ensureStockMovementCostSchema at server startup.
  await prisma.$executeRawUnsafe('ALTER TABLE "StockMovement" ADD COLUMN "weight" DECIMAL')
  await prisma.$executeRawUnsafe('CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY, "checksum" TEXT NOT NULL, "finished_at" DATETIME, "migration_name" TEXT NOT NULL, "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "applied_steps_count" INTEGER NOT NULL DEFAULT 0)')
  customer = await prisma.customer.create({ data: { name: 'Integration Customer', phone: '9999999999' } })
  branch = await prisma.branch.create({ data: { name: 'Integration Branch', code: 'TEST' } })
  seedProduct = await prisma.product.create({ data: { sku: 'EXISTING-001', name: 'Existing inventory', category: 'Bangles', sellPrice: 100, costPrice: 70, stock: 2, branchId: branch.id } })
  await ensureOperationsSchema(prisma)
  app = createApp()
  await app.ready()
})

after(async () => {
  await app?.close()
  await prisma?.$disconnect()
  if (directory) {
    const target = resolve(directory)
    assert.equal(dirname(target), resolve(tmpdir()), 'Recursive cleanup must stay directly inside the system temp folder')
    assert.ok(basename(target).startsWith('tijori-operations-test-'), 'Recursive cleanup must target this test fixture')
    await rm(target, { recursive: true, force: true })
  }
})

test('desktop schema upgrade is additive, idempotent and matches the migration checksum', async () => {
  await ensureOperationsSchema(prisma)
  const records = await prisma.$queryRawUnsafe('SELECT * FROM "_prisma_migrations" WHERE "migration_name" = ?', '20261014120000_workshop_savings_schemes')
  assert.equal(records.length, 1)
  const sql = await readFile(join(root, 'prisma/migrations/20261014120000_workshop_savings_schemes/migration.sql'), 'utf8')
  assert.equal(operationsMigrationSql, sql)
  assert.equal(records[0].checksum, createHash('sha256').update(sql).digest('hex'))
  assert.equal((await prisma.product.findUnique({ where: { id: seedProduct.id } })).stock, 2)
  assert.equal((await prisma.customer.findUnique({ where: { id: customer.id } })).name, customer.name)
  assert.deepEqual(await prisma.$queryRawUnsafe('PRAGMA foreign_key_check'), [])
})

test('all desktop migrations apply to a separate fresh SQLite database', async () => {
  const freshUrl = `file:${join(directory, 'fresh.db').replaceAll('\\', '/')}`
  const database = new DatabaseSync(join(directory, 'fresh.db'))
  try {
    database.exec('CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY, "checksum" TEXT NOT NULL, "finished_at" DATETIME, "migration_name" TEXT NOT NULL, "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "applied_steps_count" INTEGER NOT NULL DEFAULT 0)')
    for (const name of (await readdir(join(root, 'prisma/migrations'))).filter(name => /^\d/.test(name)).sort()) {
      const sql = await readFile(join(root, 'prisma/migrations', name, 'migration.sql'), 'utf8')
      database.exec('BEGIN')
      database.exec(sql)
      database.prepare('INSERT INTO "_prisma_migrations" ("id", "checksum", "migration_name", "finished_at", "applied_steps_count") VALUES (?, ?, ?, CURRENT_TIMESTAMP, 1)').run(name, createHash('sha256').update(sql).digest('hex'), name)
      database.exec('COMMIT')
    }
  } finally { database.close() }
  const fresh = new PrismaClient({ datasources: { db: { url: freshUrl } } })
  try {
    assert.equal(await fresh.serviceOrder.count(), 0)
    assert.equal(await fresh.schemePayment.count(), 0)
    assert.equal(await fresh.savingsScheme.count(), 0)
    await ensureOperationsSchema(fresh)
    assert.equal((await fresh.$queryRawUnsafe('SELECT * FROM "_prisma_migrations" WHERE "migration_name" = ?', '20261014120000_workshop_savings_schemes')).length, 1)
  } finally { await fresh.$disconnect() }
})

test('order workflow enforces transitions, balanced returns, permanent assignment lock and closed jobs', async () => {
  const karigar = (await request('POST', '/api/karigars', { name: 'Gold Artisan', phone: '9000000001', specialty: 'Bangles' })).karigar
  const other = (await request('POST', '/api/karigars', { name: 'Other Artisan', phone: '', specialty: '' })).karigar
  const order = (await request('POST', '/api/service-orders', orderBody())).order
  assert.equal(order.status, 'received')
  assert.match(order.reference, /^ORD-/)
  assert.equal(order.assignmentLocked, false)
  await request('PATCH', `/api/service-orders/${order.id}`, { status: 'ready' }, 409)
  await request('PATCH', `/api/service-orders/${order.id}`, { issuedWeight: 10 }, 409)
  const assigned = (await request('PATCH', `/api/service-orders/${order.id}`, { karigarId: karigar.id })).order
  assert.equal(assigned.status, 'assigned')
  await request('PATCH', `/api/service-orders/${order.id}`, { status: 'delivered' }, 409)
  await request('PATCH', `/api/service-orders/${order.id}`, { issuedWeight: 10, status: 'in_progress' })
  await request('PATCH', `/api/service-orders/${order.id}`, { returnedWeight: 10.001 }, 409)
  await request('PATCH', `/api/service-orders/${order.id}`, { returnedWeight: 9, wastageWeight: 1.001 }, 409)
  await request('PATCH', `/api/service-orders/${order.id}`, { status: 'ready' }, 409)
  await request('PATCH', `/api/service-orders/${order.id}`, { status: 'cancelled' }, 409)
  await request('PATCH', `/api/service-orders/${order.id}`, { karigarId: other.id }, 409)
  const ready = (await request('PATCH', `/api/service-orders/${order.id}`, { returnedWeight: 9, wastageWeight: 1, wage: 200.25, status: 'ready' })).order
  assert.equal(ready.status, 'ready')
  assert.equal(ready.assignmentLocked, true)
  await request('PATCH', `/api/service-orders/${order.id}`, { status: 'delivered' })
  await request('PATCH', `/api/service-orders/${order.id}`, { notes: 'Edit closed job' }, 409)
  const history = (await request('GET', `/api/service-orders/${order.id}/history`)).history
  assert.equal(history.length, 5, 'Failed mutations do not write audit entries')
  assert.ok(history.every(entry => JSON.parse(entry.details).after))
  const correction = (await request('POST', '/api/service-orders', orderBody({ kind: 'repair', karigarId: karigar.id }))).order
  assert.match(correction.reference, /^REP-/)
  await request('PATCH', `/api/service-orders/${correction.id}`, { issuedWeight: 1 })
  await request('PATCH', `/api/service-orders/${correction.id}`, { issuedWeight: 0 })
  const corrected = (await request('GET', '/api/service-orders')).orders.find(item => item.id === correction.id)
  assert.equal(corrected.assignmentLocked, true)
  await request('PATCH', `/api/service-orders/${correction.id}`, { karigarId: other.id }, 409)
  await request('PATCH', `/api/service-orders/${correction.id}`, { status: 'cancelled' })
  await request('PATCH', `/api/service-orders/${correction.id}`, { status: 'assigned' }, 409)
})

test('inactive and missing links are rejected, karigar balances stay separated by metal and purity', async () => {
  const karigar = (await request('POST', '/api/karigars', { name: 'Mixed Artisan', phone: '', specialty: '' })).karigar
  const gold = (await request('POST', '/api/service-orders', orderBody({ karigarId: karigar.id }))).order
  const silver = (await request('POST', '/api/service-orders', orderBody({ karigarId: karigar.id, metal: 'Silver', purity: '925' }))).order
  await request('PATCH', `/api/service-orders/${gold.id}`, { issuedWeight: 10, returnedWeight: 8, wastageWeight: 0.5, wage: 50 })
  await request('PATCH', `/api/service-orders/${silver.id}`, { issuedWeight: 20, returnedWeight: 19, wage: 75 })
  await request('PATCH', `/api/karigars/${karigar.id}`, { active: false })
  await request('POST', '/api/service-orders', orderBody({ karigarId: karigar.id }), 409)
  const unassigned = (await request('POST', '/api/service-orders', orderBody())).order
  await request('PATCH', `/api/service-orders/${unassigned.id}`, { karigarId: karigar.id }, 409)
  await request('PATCH', `/api/service-orders/${gold.id}`, { notes: 'Existing inactive assignment can be completed' })
  const summary = (await request('GET', '/api/karigars')).karigars.find(item => item.id === karigar.id)
  assert.equal(summary.openJobs, 2)
  assert.equal(summary.wages, 125)
  assert.deepEqual(summary.metalBalances, [
    { metal: 'Gold', purity: '22K', issuedWeight: 10, returnedWeight: 8, wastageWeight: 0.5, balanceWeight: 1.5 },
    { metal: 'Silver', purity: '925', issuedWeight: 20, returnedWeight: 19, wastageWeight: 0, balanceWeight: 1 },
  ])
  await request('POST', '/api/service-orders', orderBody({ customerId: 'missing' }), 404)
  await request('POST', '/api/service-orders', orderBody({ karigarId: 'missing' }), 404)
  await request('PATCH', '/api/service-orders/missing', { notes: 'Missing' }, 404)
  await request('GET', '/api/service-orders/missing/history', undefined, 404)
  await request('PATCH', '/api/karigars/missing', { active: false }, 404)
})

test('strict date and decimal validation returns readable 400s without writing orders', async () => {
  const beforeCount = await prisma.serviceOrder.count()
  for (const body of [
    orderBody({ estimate: 0.001 }), orderBody({ estimate: 1.000000001 }), orderBody({ estimate: -1 }), orderBody({ estimate: 1_000_000_001 }),
    orderBody({ deliveryDate: '2025-02-29' }), orderBody({ deliveryDate: '2026-13-01' }),
    orderBody({ deliveryDate: '2026-10-14T12:00:00Z' }), orderBody({ description: '  ' }), orderBody({ ignored: 'unknown' }),
  ]) await request('POST', '/api/service-orders', body, 400)
  assert.equal(await prisma.serviceOrder.count(), beforeCount)
  const order = (await request('POST', '/api/service-orders', orderBody())).order
  await request('PATCH', `/api/service-orders/${order.id}`, { issuedWeight: 1.0001 }, 400)
  await request('PATCH', `/api/service-orders/${order.id}`, { issuedWeight: 1.0000000001 }, 400)
  await request('PATCH', `/api/service-orders/${order.id}`, { wage: 0.001 }, 400)
  await request('PATCH', `/api/service-orders/${order.id}`, {}, 400)
})

test('schemes clamp month ends, track overdue missing installments and validate all payment dates', async () => {
  assert.equal(date(addCalendarMonths(calendar('2025-01-31'), 1)), '2025-02-28')
  assert.equal(date(addCalendarMonths(calendar('2024-01-31'), 1)), '2024-02-29')
  assert.equal(date(addCalendarMonths(calendar('2025-01-31'), 2)), '2025-03-31')
  const startDate = `${new Date().getUTCFullYear() - 1}-01-31`
  const scheme = (await request('POST', '/api/savings-schemes', schemeBody({ startDate }))).scheme
  assert.equal(scheme.maturityDate, `${new Date().getUTCFullYear() - 1}-03-31`)
  assert.equal(scheme.nextDueDate, startDate)
  assert.equal(scheme.overdue, true)
  await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 1, reference: 'FUTURE', paidAt: offsetDate(1) }, 400)
  await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 1, reference: 'EARLY', paidAt: `${new Date().getUTCFullYear() - 2}-12-31` }, 400)
  await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 3, reference: 'RANGE', paidAt: indiaDate() }, 400)
  await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 1.5, reference: 'INTEGER', paidAt: indiaDate() }, 400)
  await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 1, reference: 'AMOUNT', paidAt: indiaDate(), amount: 0.01 }, 400)
  await request('POST', `/api/savings-schemes/${scheme.id}/redeem`, { reference: 'UNPAID' }, 409)
  const partial = (await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 2, reference: 'PARTIAL-SECOND', paidAt: indiaDate() })).scheme
  assert.equal(partial.totalPaid, 100)
  assert.equal(partial.nextDueDate, startDate, 'The first missing installment remains due after an out-of-order payment')
  assert.equal(partial.status, 'active', 'Past maturity is not matured until every installment is paid')
  await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 2, reference: 'DUPLICATE-INSTALLMENT', paidAt: indiaDate() }, 409)
  const second = (await request('POST', '/api/savings-schemes', schemeBody())).scheme
  await request('POST', `/api/savings-schemes/${second.id}/payments`, { installment: 1, reference: 'PARTIAL-SECOND', paidAt: indiaDate() }, 409)
  await request('POST', '/api/savings-schemes', schemeBody({ monthlyAmount: 0 }), 400)
  await request('POST', '/api/savings-schemes', schemeBody({ monthlyAmount: 1.001 }), 400)
  await request('POST', '/api/savings-schemes', schemeBody({ months: 61 }), 400)
  await request('POST', '/api/savings-schemes', schemeBody({ customerId: 'missing' }), 404)
  await request('POST', '/api/savings-schemes/missing/payments', { installment: 1, reference: 'MISSING', paidAt: indiaDate() }, 404)
  await request('POST', '/api/savings-schemes/missing/redeem', { reference: 'MISSING' }, 404)
})

test('scheme redemption creates exactly one atomic customer advance and rejects repeats and premature redemption', async () => {
  const scheme = (await request('POST', '/api/savings-schemes', schemeBody({ months: 1 }))).scheme
  const matured = (await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 1, reference: 'REDEEM-PAYMENT', paidAt: indiaDate() })).scheme
  assert.equal(matured.status, 'matured')
  assert.equal(matured.redemptionValue, 125)
  await request('POST', `/api/savings-schemes/${scheme.id}/redeem`, { reference: 'REDEEM-PAYMENT' }, 409)
  const redeemed = (await request('POST', `/api/savings-schemes/${scheme.id}/redeem`, { reference: 'REDEEM-CREDIT' })).scheme
  assert.equal(redeemed.status, 'redeemed')
  assert.equal(redeemed.nextDueDate, null)
  assert.equal(redeemed.overdue, false)
  assert.ok(redeemed.redeemedAt)
  await request('POST', `/api/savings-schemes/${scheme.id}/redeem`, { reference: 'REDEEM-AGAIN' }, 409)
  await request('POST', `/api/savings-schemes/${scheme.id}/payments`, { installment: 1, reference: 'PAY-AFTER-REDEEM', paidAt: indiaDate() }, 409)
  const credits = await prisma.customerTransaction.findMany({ where: { reference: 'REDEEM-CREDIT' } })
  assert.equal(credits.length, 1)
  assert.equal(credits[0].type, 'advance')
  assert.equal(Number(credits[0].amount), 125)
  assert.equal((await prisma.savingsScheme.findUnique({ where: { id: scheme.id } })).redemptionTransactionId, credits[0].id)
  assert.equal(await prisma.auditLog.count({ where: { entityType: 'SavingsScheme', entityId: scheme.id } }), 3)
  const future = (await request('POST', '/api/savings-schemes', schemeBody({ startDate: indiaDate(), months: 1 }))).scheme
  await request('POST', `/api/savings-schemes/${future.id}/payments`, { installment: 1, reference: 'REDEEM-CREDIT', paidAt: indiaDate() }, 409)
  await request('POST', `/api/savings-schemes/${future.id}/payments`, { installment: 1, reference: 'FUTURE-MATURE-PAY', paidAt: indiaDate() })
  await request('POST', `/api/savings-schemes/${future.id}/redeem`, { reference: 'PREMATURE' }, 409)
  const concurrent = (await request('POST', '/api/savings-schemes', schemeBody({ months: 1 }))).scheme
  await request('POST', `/api/savings-schemes/${concurrent.id}/payments`, { installment: 1, reference: 'CONCURRENT-PAY', paidAt: indiaDate() })
  const outcomes = await Promise.all([
    app.inject({ method: 'POST', url: `/api/savings-schemes/${concurrent.id}/redeem`, payload: { reference: 'CONCURRENT-A' } }),
    app.inject({ method: 'POST', url: `/api/savings-schemes/${concurrent.id}/redeem`, payload: { reference: 'CONCURRENT-B' } }),
  ])
  assert.deepEqual(outcomes.map(response => response.statusCode).sort(), [200, 409], outcomes.map(response => response.body).join('\n'))
  assert.equal(await prisma.customerTransaction.count({ where: { reference: { in: ['CONCURRENT-A', 'CONCURRENT-B'] } } }), 1)
  assert.equal(await prisma.auditLog.count({ where: { entityType: 'SavingsScheme', entityId: concurrent.id, action: 'redeemed' } }), 1)
})

test('stock ageing uses latest receipt, paid sales, rolling windows, recorded cost and accurate summaries', async () => {
  const makeProduct = (sku, stock, sellPrice, costPrice, createdAt) => prisma.product.create({ data: { sku, name: sku, category: 'Test', stock, sellPrice, costPrice, createdAt, branchId: branch.id } })
  const dead = await makeProduct('AGE-DEAD', 2, 150, 100, ago(180))
  const fast = await makeProduct('AGE-FAST', 3, 200, 0, ago(180))
  const slow = await makeProduct('AGE-SLOW', 4, 300, null, ago(180))
  const recent = await makeProduct('AGE-RECENT', 5, 400, 200, ago(180))
  const boundary = await makeProduct('AGE-BOUNDARY', 1, 500, 400, ago(180))
  await makeProduct('AGE-EMPTY', 0, 999, 999, ago(180))
  await prisma.stockMovement.create({ data: { productId: recent.id, direction: 'in', quantity: 5, reason: 'purchase', createdAt: ago(5) } })
  await prisma.stockMovement.create({ data: { productId: recent.id, direction: 'in', quantity: 5, reason: 'purchase', createdAt: ago(120) } })
  await prisma.stockMovement.create({ data: { productId: dead.id, direction: 'out', quantity: 1, reason: 'adjustment', createdAt: ago(1) } })
  const sale = async (product, quantity, status, days, suffix) => prisma.sale.create({ data: {
    invoiceNumber: `TEST-SALE-${suffix}`, subtotal: 1, tax: 0, total: 1, status, createdAt: ago(days),
    saleItems: { create: { productId: product.id, quantity, unitPrice: 1, taxSnapshot: 0 } },
  } })
  await sale(fast, 3, 'paid', 5, 'FAST')
  await sale(slow, 1, 'paid', 7, 'SLOW')
  await sale(dead, 2, 'draft', 1, 'DRAFT')
  await sale(boundary, 3, 'paid', 30 + 1 / 24, 'OUTSIDE-WINDOW')
  const report = await request('GET', '/api/reports/stock-ageing?deadStockDays=90&lowStockThreshold=3&salesWindowDays=30')
  const row = sku => report.products.find(product => product.sku === sku)
  assert.equal(row('AGE-DEAD').movement, 'dead')
  assert.equal(row('AGE-DEAD').stockValue, 200)
  assert.equal(row('AGE-DEAD').lastSoldAt, null, 'Draft sales do not count')
  assert.equal(row('AGE-DEAD').ageDays, 180, 'An outward movement does not reset stock age')
  assert.equal(row('AGE-FAST').movement, 'fast')
  assert.equal(row('AGE-FAST').soldQuantity, 3)
  assert.equal(row('AGE-FAST').stockValue, 0, 'Recorded zero cost is preserved')
  assert.equal(row('AGE-SLOW').movement, 'slow')
  assert.equal(row('AGE-SLOW').stockValue, 1200, 'Selling price is used only when cost is missing')
  assert.equal(row('AGE-RECENT').movement, 'new')
  assert.equal(row('AGE-RECENT').ageDays, 5)
  assert.equal(row('AGE-BOUNDARY').soldQuantity, 0, 'A sale 30 days and an hour ago is outside the rolling 30-day window')
  assert.equal(row('AGE-BOUNDARY').movement, 'slow', 'A sale outside the sales window but within the dead window prevents dead status')
  assert.ok(!row('AGE-EMPTY'))
  assert.equal(row('AGE-DEAD').branchName, branch.name)
  const values = report.products.reduce((total, product) => total + product.stockValue, 0)
  assert.equal(report.summary.stockValue, values)
  assert.equal(report.summary.deadStockValue, 200)
  assert.equal(report.summary.deadStockItems, 1)
  assert.equal(report.summary.lowStockItems, 4)
  assert.equal(report.summary.fastMovingItems, 1)
  const historical = await makeProduct('AGE-HISTORICAL', 1, 100, 100, ago(200))
  await sale(historical, 5, 'paid', 150, 'HISTORICAL')
  const wideWindow = await request('GET', '/api/reports/stock-ageing?deadStockDays=90&salesWindowDays=365')
  assert.equal(wideWindow.products.find(item => item.id === historical.id).movement, 'dead', 'Dead status takes priority when the sales window exceeds the dead period')
  for (const query of ['deadStockDays=0', 'lowStockThreshold=-1', 'salesWindowDays=366', 'deadStockDays=abc']) await request('GET', `/api/reports/stock-ageing?${query}`, undefined, 400)
})

test('all records survive a fresh client and application restart', async () => {
  const beforeOrders = (await request('GET', '/api/service-orders')).orders
  const beforeSchemes = (await request('GET', '/api/savings-schemes')).schemes
  const beforeKarigars = (await request('GET', '/api/karigars')).karigars
  await app.close()
  await prisma.$disconnect()
  prisma = new PrismaClient({ datasources: { db: { url } } })
  await ensureOperationsSchema(prisma)
  app = createApp()
  await app.ready()
  assert.deepEqual((await request('GET', '/api/service-orders')).orders, beforeOrders)
  assert.deepEqual((await request('GET', '/api/savings-schemes')).schemes, beforeSchemes)
  assert.deepEqual((await request('GET', '/api/karigars')).karigars, beforeKarigars)
  assert.deepEqual(await prisma.$queryRawUnsafe('PRAGMA foreign_key_check'), [])
})
