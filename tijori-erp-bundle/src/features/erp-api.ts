export type CustomerOption = { id: string; name: string; phone: string }
export type OrderStatus = 'received' | 'assigned' | 'in_progress' | 'ready' | 'delivered' | 'cancelled'
export type Karigar = {
  id: string; name: string; phone: string; specialty: string; active: boolean
  openJobs: number; issuedWeight: number; returnedWeight: number; wastageWeight: number; balanceWeight: number; wages: number
  metalBalances: { metal: string; purity: string; issuedWeight: number; returnedWeight: number; wastageWeight: number; balanceWeight: number }[]
}
export type ServiceOrder = {
  id: string; reference: string; kind: 'order' | 'repair'; customerId: string; customerName: string; customerPhone: string
  description: string; deliveryDate: string; estimate: number; status: OrderStatus; karigarId: string | null; karigarName: string
  metal: string; purity: string; issuedWeight: number; returnedWeight: number; wastageWeight: number; wage: number; assignmentLocked: boolean
  notes: string; createdAt: string; updatedAt: string
}
export type OrderHistory = { id: string; action: string; details: string; createdAt: string }
export type SchemePayment = { id: string; installment: number; amount: number; reference: string; paidAt: string }
export type SavingsScheme = {
  id: string; reference: string; customerId: string; customerName: string; customerPhone: string; name: string
  monthlyAmount: number; months: number; bonusAmount: number; startDate: string; maturityDate: string
  status: 'active' | 'matured' | 'redeemed'; paidInstallments: number; totalPaid: number; redemptionValue: number
  nextDueDate: string | null; overdue: boolean; payments: SchemePayment[]; redeemedAt: string | null; redemptionReference: string | null
}
export type StockAgeingRow = {
  id: string; sku: string; name: string; category: string; branchName: string; stock: number; stockValue: number
  ageDays: number; lastReceivedAt: string; lastSoldAt: string | null; soldQuantity: number; movement: 'fast' | 'slow' | 'dead' | 'new'
}
export type StockAgeingReport = {
  asOf: string; deadStockDays: number; lowStockThreshold: number; salesWindowDays: number; products: StockAgeingRow[]
  summary: { stockValue: number; deadStockValue: number; deadStockItems: number; lowStockItems: number; fastMovingItems: number }
}

export async function erpRequest<T>(url: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers)
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const response = await fetch(url, {
    ...options,
    headers,
  })
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null)
    const message = payload !== null && typeof payload === 'object' && 'message' in payload && typeof payload.message === 'string' ? payload.message : ''
    throw new Error(message || `Request failed (${response.status})`)
  }
  return await response.json() as T
}

export const money = (value: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(value)
export const weight = (value: number) => `${value.toFixed(3)} g`
export const dateLabel = (value: string) => new Date(value).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })
export const todayDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

export function downloadCsv(name: string, records: Record<string, string | number>[]) {
  if (!records.length) return
  const headers = Object.keys(records[0])
  const cell = (value: string | number) => {
    let text = String(value)
    if (typeof value === 'string' && /^\s*[=+\-@]/.test(text)) text = `'${text}`
    return `"${text.replace(/"/g, '""')}"`
  }
  const content = [headers.map(cell).join(','), ...records.map(row => headers.map(key => cell(row[key] ?? '')).join(','))].join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${name}.csv`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
