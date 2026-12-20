import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'

const DAY = 86_400_000
const terminal = new Set(['delivered', 'cancelled'])
const statuses = ['received', 'assigned', 'in_progress', 'ready', 'delivered', 'cancelled'] as const
const transitions: Record<string, readonly string[]> = {
  received: ['assigned', 'cancelled'], assigned: ['in_progress', 'cancelled'],
  in_progress: ['ready', 'cancelled'], ready: ['delivered', 'in_progress', 'cancelled'],
  delivered: [], cancelled: [],
}
const roundMoney = (value: number) => Math.round(value * 100) / 100
const roundWeight = (value: number) => Math.round(value * 1000) / 1000
const precise = (places: number, max: number) => z.number().finite().min(0).max(max).refine(
  value => Number(value.toFixed(places)) === value,
  `Use at most ${places} decimal places.`,
)
const money = precise(2, 1_000_000_000)
const weight = precise(3, 1_000_000)
const requiredText = (max: number) => z.string().trim().min(1).max(max)
const shortText = (max: number) => z.string().trim().max(max)

export function indiaDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value)
  const part = (type: string) => parts.find(p => p.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}
const isoDate = (value: Date) => value.toISOString().slice(0, 10)
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in YYYY-MM-DD format.').refine(value => {
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && isoDate(date) === value && value >= '1900-01-01' && value <= '2200-12-31'
}, 'Enter a valid calendar date.')
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`)
export function addCalendarMonths(value: Date, months: number) {
  const target = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(value.getUTCDate(), lastDay))
  return target
}
const uniqueReference = (prefix: string) => `${prefix}-${indiaDate().replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`

class BusinessError extends Error {
  constructor(public statusCode: number, message: string) { super(message) }
}
function fail(status: number, message: string): never { throw new BusinessError(status, message) }

const orderInclude = { customer: true, karigar: true } satisfies Prisma.ServiceOrderInclude
type Order = Prisma.ServiceOrderGetPayload<{ include: typeof orderInclude }>
const serializeOrder = (order: Order) => ({
  id: order.id, reference: order.reference, kind: order.kind,
  customerId: order.customerId, customerName: order.customer.name, customerPhone: order.customer.phone ?? '',
  description: order.description, deliveryDate: isoDate(order.deliveryDate), estimate: Number(order.estimate),
  status: order.status, karigarId: order.karigarId, karigarName: order.karigar?.name ?? '', assignmentLocked: order.metalIssued,
  metal: order.metal, purity: order.purity, issuedWeight: Number(order.issuedWeight),
  returnedWeight: Number(order.returnedWeight), wastageWeight: Number(order.wastageWeight), wage: Number(order.wage),
  notes: order.notes, createdAt: order.createdAt.toISOString(), updatedAt: order.updatedAt.toISOString(),
})
const schemeInclude = { customer: true, payments: { orderBy: { installment: 'asc' as const } } } satisfies Prisma.SavingsSchemeInclude
type Scheme = Prisma.SavingsSchemeGetPayload<{ include: typeof schemeInclude }>
const serializeScheme = (scheme: Scheme) => {
  const today = indiaDate()
  const paid = new Set(scheme.payments.map(payment => payment.installment))
  const next = Array.from({ length: scheme.months }, (_, index) => index + 1).find(installment => !paid.has(installment))
  const totalPaid = roundMoney(scheme.payments.reduce((total, payment) => total + Number(payment.amount), 0))
  const nextDueDate = next && scheme.status !== 'redeemed' ? isoDate(addCalendarMonths(scheme.startDate, next - 1)) : null
  return {
    id: scheme.id, reference: scheme.reference, customerId: scheme.customerId,
    customerName: scheme.customer.name, customerPhone: scheme.customer.phone ?? '', name: scheme.name,
    monthlyAmount: Number(scheme.monthlyAmount), months: scheme.months, bonusAmount: Number(scheme.bonusAmount),
    startDate: isoDate(scheme.startDate), maturityDate: isoDate(scheme.maturityDate),
    status: scheme.status === 'redeemed' ? 'redeemed' : paid.size === scheme.months && isoDate(scheme.maturityDate) <= today ? 'matured' : 'active',
    paidInstallments: paid.size, totalPaid, redemptionValue: roundMoney(totalPaid + Number(scheme.bonusAmount)),
    nextDueDate, overdue: nextDueDate !== null && nextDueDate < today,
    payments: scheme.payments.map(payment => ({
      id: payment.id, installment: payment.installment, amount: Number(payment.amount),
      reference: payment.reference, paidAt: isoDate(payment.paidAt),
    })),
    redeemedAt: scheme.redeemedAt?.toISOString() ?? null, redemptionReference: scheme.redemptionReference,
  }
}

const createOrderSchema = z.object({
  kind: z.enum(['order', 'repair']), customerId: requiredText(100), description: requiredText(2000),
  deliveryDate: calendarDate, estimate: money.default(0), metal: requiredText(80), purity: requiredText(40),
  notes: shortText(4000).default(''), karigarId: requiredText(100).optional(),
}).strict()
const updateOrderSchema = z.object({
  status: z.enum(statuses).optional(), karigarId: requiredText(100).nullable().optional(),
  issuedWeight: weight.optional(), returnedWeight: weight.optional(), wastageWeight: weight.optional(),
  wage: money.optional(), notes: shortText(4000).optional(), deliveryDate: calendarDate.optional(), estimate: money.optional(),
}).strict().refine(body => Object.keys(body).length > 0, 'Choose at least one field to update.')
const karigarSchema = z.object({ name: requiredText(160), phone: shortText(40).default(''), specialty: shortText(160).default('') }).strict()
const updateKarigarSchema = z.object({ name: requiredText(160).optional(), phone: shortText(40).optional(), specialty: shortText(160).optional(), active: z.boolean().optional() }).strict()
  .refine(body => Object.keys(body).length > 0, 'Choose at least one field to update.')
const createSchemeSchema = z.object({
  customerId: requiredText(100), name: requiredText(160), monthlyAmount: money.refine(value => value > 0, 'Monthly amount must be greater than zero.'),
  months: z.number().int().min(1).max(60), bonusAmount: money.default(0), startDate: calendarDate,
}).strict()
const receiptSchema = z.object({ reference: requiredText(100) }).strict()
const paymentSchema = z.object({ installment: z.number().int().min(1).max(60), reference: requiredText(100), paidAt: calendarDate }).strict()

export function registerOperationsRoutes(app: FastifyInstance, prisma: PrismaClient, getActor?: () => string) {
  const audit = (tx: Prisma.TransactionClient, action: string, entityType: string, entityId: string, details: unknown) =>
    tx.auditLog.create({ data: { actor: getActor?.() ?? 'local-user', action, entityType, entityId, details: JSON.stringify(details) } })
  app.register(async routes => {
    // Scoped to the new endpoints, so their validation errors always reach the UI as actionable 400s.
    routes.setErrorHandler((error, request, reply) => {
      if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, message: error.issues.map(issue => `${issue.path.join('.') || 'Request'}: ${issue.message}`).join(' ') })
      if (error instanceof BusinessError) return reply.code(error.statusCode).send({ ok: false, message: error.message })
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') return reply.code(409).send({ ok: false, message: 'That reference or installment already exists. Use a unique reference and unpaid installment.' })
        if (error.code === 'P2003' || error.code === 'P2025') return reply.code(404).send({ ok: false, message: 'The linked customer, karigar, or scheme no longer exists.' })
        if (['P2034', 'P2028', 'P1008'].includes(error.code)) return reply.code(409).send({ ok: false, message: 'Another change is in progress. Refresh and try again.' })
      }
      request.log.error(error)
      return reply.code(error.statusCode ?? 500).send({ ok: false, message: error.statusCode === 400 ? error.message : 'Could not complete this operation. Try again.' })
    })

    routes.get('/api/service-orders', async () => ({
      orders: (await prisma.serviceOrder.findMany({ include: orderInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })).map(serializeOrder),
    }))

    routes.post('/api/service-orders', async request => {
      const body = createOrderSchema.parse(request.body)
      const order = await prisma.$transaction(async tx => {
        if (!await tx.customer.findUnique({ where: { id: body.customerId } })) fail(404, 'Customer not found.')
        if (body.karigarId) {
          const karigar = await tx.karigar.findUnique({ where: { id: body.karigarId } })
          if (!karigar) fail(404, 'Karigar not found.')
          if (!karigar.active) fail(409, 'This karigar is inactive. Choose an active karigar.')
        }
        const created = await tx.serviceOrder.create({ data: {
          ...body, deliveryDate: asDate(body.deliveryDate), reference: uniqueReference(body.kind === 'repair' ? 'REP' : 'ORD'),
          status: body.karigarId ? 'assigned' : 'received',
        }, include: orderInclude })
        await audit(tx, 'created', 'ServiceOrder', created.id, { after: serializeOrder(created) })
        return created
      })
      return { ok: true, order: serializeOrder(order) }
    })

    routes.patch('/api/service-orders/:id', async request => {
      const { id } = request.params as { id: string }
      const body = updateOrderSchema.parse(request.body)
      const order = await prisma.$transaction(async tx => {
        const current = await tx.serviceOrder.findUnique({ where: { id }, include: orderInclude })
        if (!current) fail(404, 'Order or repair not found.')
        if (terminal.has(current.status)) fail(409, 'Delivered and cancelled jobs are closed and cannot be edited.')
        const karigarId = body.karigarId === undefined ? current.karigarId : body.karigarId
        // Assigning a received job also advances its status; clearing assignment stays received.
        const status = body.status ?? (current.status === 'received' && karigarId ? 'assigned' : current.status)
        if (status !== current.status && !transitions[current.status].includes(status)) fail(409, `Cannot move from ${current.status.replaceAll('_', ' ')} to ${status.replaceAll('_', ' ')}.`)
        if ((current.metalIssued || Number(current.issuedWeight) > 0) && karigarId !== current.karigarId) fail(409, 'Karigar cannot change after metal has been issued.')
        if (['assigned', 'in_progress', 'ready', 'delivered'].includes(status) && !karigarId) fail(409, 'Assign a karigar before advancing this job.')
        if (status === 'received' && karigarId) fail(409, 'A job with an assigned karigar must use assigned status.')
        if (karigarId && karigarId !== current.karigarId) {
          const karigar = await tx.karigar.findUnique({ where: { id: karigarId } })
          if (!karigar) fail(404, 'Karigar not found.')
          if (!karigar.active) fail(409, 'This karigar is inactive. Choose an active karigar.')
        }
        const issued = Math.round((body.issuedWeight ?? Number(current.issuedWeight)) * 1000)
        const returned = Math.round((body.returnedWeight ?? Number(current.returnedWeight)) * 1000)
        const wastage = Math.round((body.wastageWeight ?? Number(current.wastageWeight)) * 1000)
        if (returned + wastage > issued) fail(409, 'Returned metal plus wastage cannot exceed issued metal.')
        if (issued > 0 && !karigarId) fail(409, 'Assign a karigar before recording issued metal.')
        if (status === 'received' && issued > 0) fail(409, 'Received jobs cannot have metal issued.')
        if (['ready', 'delivered', 'cancelled'].includes(status) && issued !== returned + wastage) fail(409, 'Account for all issued metal as returned metal or wastage before closing or marking ready.')
        const updated = await tx.serviceOrder.update({ where: { id }, data: {
          ...body, status, karigarId, metalIssued: current.metalIssued || issued > 0, ...(body.deliveryDate ? { deliveryDate: asDate(body.deliveryDate) } : {}),
        }, include: orderInclude })
        await audit(tx, 'updated', 'ServiceOrder', id, { before: serializeOrder(current), after: serializeOrder(updated) })
        return updated
      })
      return { ok: true, order: serializeOrder(order) }
    })

    routes.get('/api/service-orders/:id/history', async request => {
      const { id } = request.params as { id: string }
      if (!await prisma.serviceOrder.findUnique({ where: { id } })) fail(404, 'Order or repair not found.')
      const entries = await prisma.auditLog.findMany({ where: { entityType: 'ServiceOrder', entityId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
      return { history: entries.map(entry => ({ id: entry.id, action: entry.action, details: entry.details ?? '', createdAt: entry.createdAt.toISOString() })) }
    })

    routes.get('/api/karigars', async () => {
      const karigars = await prisma.karigar.findMany({ include: { orders: true }, orderBy: { name: 'asc' } })
      return { karigars: karigars.map(karigar => {
        const groups = new Map<string, { metal: string; purity: string; issuedWeight: number; returnedWeight: number; wastageWeight: number; balanceWeight: number }>()
        for (const order of karigar.orders) {
          const key = JSON.stringify([order.metal, order.purity])
          const totals = groups.get(key) ?? { metal: order.metal, purity: order.purity, issuedWeight: 0, returnedWeight: 0, wastageWeight: 0, balanceWeight: 0 }
          totals.issuedWeight = roundWeight(totals.issuedWeight + Number(order.issuedWeight))
          totals.returnedWeight = roundWeight(totals.returnedWeight + Number(order.returnedWeight))
          totals.wastageWeight = roundWeight(totals.wastageWeight + Number(order.wastageWeight))
          totals.balanceWeight = roundWeight(totals.issuedWeight - totals.returnedWeight - totals.wastageWeight)
          groups.set(key, totals)
        }
        const metalBalances = [...groups.values()]
        return {
          id: karigar.id, name: karigar.name, phone: karigar.phone, specialty: karigar.specialty, active: karigar.active,
          openJobs: karigar.orders.filter(order => !terminal.has(order.status)).length,
          issuedWeight: roundWeight(metalBalances.reduce((sum, group) => sum + group.issuedWeight, 0)),
          returnedWeight: roundWeight(metalBalances.reduce((sum, group) => sum + group.returnedWeight, 0)),
          wastageWeight: roundWeight(metalBalances.reduce((sum, group) => sum + group.wastageWeight, 0)),
          balanceWeight: roundWeight(metalBalances.reduce((sum, group) => sum + group.balanceWeight, 0)),
          wages: roundMoney(karigar.orders.reduce((sum, order) => sum + Number(order.wage), 0)), metalBalances,
        }
      }) }
    })

    routes.post('/api/karigars', async request => {
      const body = karigarSchema.parse(request.body)
      const karigar = await prisma.$transaction(async tx => {
        const created = await tx.karigar.create({ data: body })
        await audit(tx, 'created', 'Karigar', created.id, { after: created })
        return created
      })
      return { ok: true, karigar }
    })

    routes.patch('/api/karigars/:id', async request => {
      const { id } = request.params as { id: string }
      const body = updateKarigarSchema.parse(request.body)
      const karigar = await prisma.$transaction(async tx => {
        const current = await tx.karigar.findUnique({ where: { id } })
        if (!current) fail(404, 'Karigar not found.')
        const updated = await tx.karigar.update({ where: { id }, data: body })
        await audit(tx, 'updated', 'Karigar', id, { before: current, after: updated })
        return updated
      })
      return { ok: true, karigar }
    })

    routes.get('/api/savings-schemes', async () => ({
      schemes: (await prisma.savingsScheme.findMany({ include: schemeInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })).map(serializeScheme),
    }))

    routes.post('/api/savings-schemes', async request => {
      const body = createSchemeSchema.parse(request.body)
      const scheme = await prisma.$transaction(async tx => {
        if (!await tx.customer.findUnique({ where: { id: body.customerId } })) fail(404, 'Customer not found.')
        const startDate = asDate(body.startDate)
        const maturityDate = addCalendarMonths(startDate, body.months)
        if (isoDate(maturityDate) > '2200-12-31') fail(400, 'The scheme maturity date is outside the supported calendar range.')
        const created = await tx.savingsScheme.create({ data: { ...body, startDate, maturityDate, reference: uniqueReference('SCH') }, include: schemeInclude })
        await audit(tx, 'created', 'SavingsScheme', created.id, { after: serializeScheme(created) })
        return created
      })
      return { ok: true, scheme: serializeScheme(scheme) }
    })

    routes.post('/api/savings-schemes/:id/payments', async request => {
      const { id } = request.params as { id: string }
      const body = paymentSchema.parse(request.body)
      const scheme = await prisma.$transaction(async tx => {
        const current = await tx.savingsScheme.findUnique({ where: { id }, include: schemeInclude })
        if (!current) fail(404, 'Savings scheme not found.')
        if (current.status === 'redeemed') fail(409, 'This scheme has already been redeemed and cannot accept payments.')
        if (body.installment > current.months) fail(400, `Installment must be between 1 and ${current.months}.`)
        if (body.paidAt < isoDate(current.startDate)) fail(400, 'Payment date cannot be before the scheme start date.')
        if (body.paidAt > indiaDate()) fail(400, 'Payment date cannot be in the future.')
        if (current.payments.some(payment => payment.installment === body.installment)) fail(409, 'That installment has already been paid.')
        if (await tx.schemePayment.findUnique({ where: { reference: body.reference } }) || await tx.customerTransaction.findFirst({ where: { reference: body.reference } })) fail(409, 'A payment or customer credit with that receipt reference already exists.')
        await tx.schemePayment.create({ data: { ...body, paidAt: asDate(body.paidAt), schemeId: id, amount: current.monthlyAmount } })
        await audit(tx, 'installment_paid', 'SavingsScheme', id, { installment: body.installment, reference: body.reference, amount: Number(current.monthlyAmount), paidAt: body.paidAt })
        return tx.savingsScheme.findUniqueOrThrow({ where: { id }, include: schemeInclude })
      })
      return { ok: true, scheme: serializeScheme(scheme) }
    })

    routes.post('/api/savings-schemes/:id/redeem', async request => {
      const { id } = request.params as { id: string }
      const body = receiptSchema.parse(request.body)
      const scheme = await prisma.$transaction(async tx => {
        const current = await tx.savingsScheme.findUnique({ where: { id }, include: schemeInclude })
        if (!current) fail(404, 'Savings scheme not found.')
        if (current.status === 'redeemed') fail(409, 'This scheme has already been redeemed.')
        if (current.payments.length !== current.months) fail(409, 'All installments must be paid before redemption.')
        if (isoDate(current.maturityDate) > indiaDate()) fail(409, 'The scheme has not reached its maturity date.')
        if (await tx.customerTransaction.findFirst({ where: { reference: body.reference } }) || await tx.schemePayment.findUnique({ where: { reference: body.reference } })) fail(409, 'That receipt reference is already used. Enter a unique redemption reference.')
        // Conditional write plus the transaction ensure concurrent retries cannot issue a second customer credit.
        const claimed = await tx.savingsScheme.updateMany({ where: { id, status: 'active', redeemedAt: null }, data: { status: 'redeemed', redeemedAt: new Date(), redemptionReference: body.reference } })
        if (claimed.count !== 1) fail(409, 'This scheme has already been redeemed.')
        const amount = roundMoney(current.payments.reduce((total, payment) => total + Number(payment.amount), 0) + Number(current.bonusAmount))
        const credit = await tx.customerTransaction.create({ data: {
          customerId: current.customerId, type: 'advance', amount, reference: body.reference,
          description: `Savings scheme redemption: ${current.name} (${current.reference}) including bonus ${Number(current.bonusAmount).toFixed(2)}`,
        } })
        const redeemed = await tx.savingsScheme.update({ where: { id }, data: { redemptionTransactionId: credit.id }, include: schemeInclude })
        await audit(tx, 'redeemed', 'SavingsScheme', id, { reference: body.reference, amount, customerTransactionId: credit.id })
        return redeemed
      })
      return { ok: true, scheme: serializeScheme(scheme) }
    })

    routes.get('/api/reports/stock-ageing', async request => {
      const query = z.object({
        deadStockDays: z.coerce.number().int().min(1).max(3650).default(90),
        lowStockThreshold: z.coerce.number().int().min(0).max(10000).default(3),
        salesWindowDays: z.coerce.number().int().min(1).max(365).default(30),
      }).strict().parse(request.query)
      const now = new Date()
      const windowStart = now.getTime() - query.salesWindowDays * DAY
      const deadCutoff = now.getTime() - query.deadStockDays * DAY
      const products = await prisma.product.findMany({ where: { stock: { gt: 0 } }, include: {
        branch: true, stockMovements: { where: { direction: 'in', createdAt: { lte: now } }, orderBy: { createdAt: 'desc' }, take: 1 },
        saleItems: { where: { sale: { status: 'paid', createdAt: { lte: now } } }, select: { quantity: true, sale: { select: { createdAt: true } } } },
      } })
      const rows = products.map(product => {
        const lastReceivedAt = product.stockMovements[0]?.createdAt ?? product.createdAt
        const ageDays = Math.max(0, Math.floor((now.getTime() - lastReceivedAt.getTime()) / DAY))
        const lastSoldAt = product.saleItems.reduce<Date | null>((latest, item) => !latest || item.sale.createdAt > latest ? item.sale.createdAt : latest, null)
        const soldQuantity = product.saleItems.filter(item => item.sale.createdAt.getTime() >= windowStart).reduce((sum, item) => sum + item.quantity, 0)
        const isDead = ageDays >= query.deadStockDays && (!lastSoldAt || lastSoldAt.getTime() < deadCutoff)
        const movement = isDead ? 'dead' : soldQuantity >= product.stock ? 'fast' : ageDays < query.deadStockDays && soldQuantity === 0 ? 'new' : 'slow'
        // Inventory valuation uses recorded unit cost; catalogue selling price is the fallback when cost is absent.
        const stockValue = roundMoney(Number(product.costPrice ?? product.sellPrice) * product.stock)
        return {
          id: product.id, sku: product.sku, name: product.name, category: product.category,
          branchName: product.branch?.name ?? 'Unassigned', stock: product.stock, stockValue, ageDays,
          lastReceivedAt: lastReceivedAt.toISOString(), lastSoldAt: lastSoldAt?.toISOString() ?? null, soldQuantity, movement,
        }
      }).sort((a, b) => b.ageDays - a.ageDays || a.name.localeCompare(b.name))
      return { asOf: now.toISOString(), ...query, products: rows, summary: {
        stockValue: roundMoney(rows.reduce((sum, row) => sum + row.stockValue, 0)),
        deadStockValue: roundMoney(rows.filter(row => row.movement === 'dead').reduce((sum, row) => sum + row.stockValue, 0)),
        deadStockItems: rows.filter(row => row.movement === 'dead').length,
        lowStockItems: rows.filter(row => row.stock <= query.lowStockThreshold).length,
        fastMovingItems: rows.filter(row => row.movement === 'fast').length,
      } }
    })
  })
}
