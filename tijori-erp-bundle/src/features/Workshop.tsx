import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { dateLabel, downloadCsv, erpRequest, money, todayDate, weight } from './erp-api'
import type { CustomerOption, Karigar, OrderHistory, OrderStatus, ServiceOrder } from './erp-api'
import './Workshop.css'

const statuses: OrderStatus[] = ['received', 'assigned', 'in_progress', 'ready', 'delivered', 'cancelled']
const statusNames: Record<OrderStatus, string> = { received: 'Received', assigned: 'Assigned', in_progress: 'In progress', ready: 'Ready', delivered: 'Delivered', cancelled: 'Cancelled' }
const nextStatuses: Record<OrderStatus, OrderStatus[]> = { received: ['assigned', 'cancelled'], assigned: ['in_progress', 'cancelled'], in_progress: ['ready', 'cancelled'], ready: ['delivered', 'in_progress', 'cancelled'], delivered: [], cancelled: [] }
const isOpen = (order: ServiceOrder) => order.status !== 'delivered' && order.status !== 'cancelled'
const isOverdue = (order: ServiceOrder) => isOpen(order) && order.deliveryDate < todayDate()
const balance = (order: ServiceOrder) => Math.max(0, Math.round((order.issuedWeight - order.returnedWeight - order.wastageWeight) * 1000) / 1000)
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Unable to complete this request.'

function useWorkshopData() {
  const [orders, setOrders] = useState<ServiceOrder[]>([])
  const [karigars, setKarigars] = useState<Karigar[]>([])
  const [loading, setLoading] = useState(true)
  const [errors, setErrors] = useState<string[]>([])
  const sequence = useRef(0)
  const readRecords = useCallback(() => {
    const requestId = ++sequence.current
    return Promise.allSettled([
      erpRequest<{ orders: ServiceOrder[] }>('/api/service-orders'),
      erpRequest<{ karigars: Karigar[] }>('/api/karigars'),
    ]).then(([orderResult, karigarResult]) => {
      if (sequence.current !== requestId) return
      const failures: string[] = []
      if (orderResult.status === 'fulfilled') setOrders(orderResult.value.orders)
      else failures.push(`Orders: ${errorMessage(orderResult.reason)}`)
      if (karigarResult.status === 'fulfilled') setKarigars(karigarResult.value.karigars)
      else failures.push(`Karigars: ${errorMessage(karigarResult.reason)}`)
      setErrors(failures)
      setLoading(false)
    })
  }, [])
  const reload = useCallback(async () => {
    setLoading(true)
    setErrors([])
    await readRecords()
  }, [readRecords])
  useEffect(() => {
    void readRecords()
    const onDataChanged = () => { void readRecords() }
    window.addEventListener('tijori:data-changed', onDataChanged)
    return () => {
      window.removeEventListener('tijori:data-changed', onDataChanged)
      sequence.current += 1
    }
  }, [readRecords])
  const updateOrder = (order: ServiceOrder) => setOrders(previous => previous.some(item => item.id === order.id) ? previous.map(item => item.id === order.id ? order : item) : [order, ...previous])
  const updateKarigar = (karigar: Karigar) => setKarigars(previous => previous.some(item => item.id === karigar.id) ? previous.map(item => item.id === karigar.id ? karigar : item) : [...previous, karigar])
  return { orders, karigars, loading, errors, reload, updateOrder, updateKarigar }
}

function ReadState({ loading, errors, reload }: { loading: boolean; errors: string[]; reload: () => Promise<void> }) {
  return <>
    {loading && <p className="erp-muted" role="status">Loading workshop records…</p>}
    {errors.length > 0 && <div className="erp-error" role="alert"><p>{errors.join(' · ')}</p><p>Displayed records may be incomplete or out of date.</p><button className="ghost-button" type="button" disabled={loading} onClick={() => void reload()}>Retry loading records</button></div>}
  </>
}

function NewOrder({ customers, onSaved, onCancel, onOpenCustomers }: { customers: CustomerOption[]; onSaved: (order: ServiceOrder) => void; onCancel: () => void; onOpenCustomers?: () => void }) {
  const [kind, setKind] = useState<'order' | 'repair'>('order')
  const [customerId, setCustomerId] = useState('')
  const [description, setDescription] = useState('')
  const [deliveryDate, setDeliveryDate] = useState(todayDate())
  const [estimate, setEstimate] = useState('0')
  const [metal, setMetal] = useState('Gold')
  const [purity, setPurity] = useState('22K')
  const [notes, setNotes] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    if (!customerId || !description.trim() || !purity.trim()) { setError('Choose a customer and enter the work description and purity.'); return }
    setPending(true)
    try {
      const result = await erpRequest<{ order: ServiceOrder }>('/api/service-orders', { method: 'POST', body: JSON.stringify({ kind, customerId, description: description.trim(), deliveryDate, estimate: Number(estimate), metal, purity: purity.trim(), notes: notes.trim() }) })
      onSaved(result.order)
    } catch (failure) { setError(errorMessage(failure)) }
    finally { setPending(false) }
  }
  return <section className="panel erp-section">
    <div className="panel-header"><h2>Receive an order or repair</h2><button className="ghost-button" type="button" disabled={pending} onClick={onCancel}>Close form</button></div>
    {!customers.length ? <div className="empty-state"><p>Add a customer before receiving work so the job stays linked to their account.</p>{onOpenCustomers && <button className="primary-button" type="button" onClick={onOpenCustomers}>Add a customer</button>}</div> : <form onSubmit={submit}>
      <fieldset disabled={pending} className="workshop-fieldset">
        <div className="erp-form-grid">
          <label className="customer-field">Work type<select value={kind} onChange={event => setKind(event.target.value as 'order' | 'repair')}><option value="order">Custom order</option><option value="repair">Repair</option></select></label>
          <label className="customer-field">Customer<select required value={customerId} onChange={event => setCustomerId(event.target.value)}><option value="">Choose a customer</option>{customers.map(customer => <option value={customer.id} key={customer.id}>{customer.name}{customer.phone ? ` · ${customer.phone}` : ''}</option>)}</select></label>
          <label className="customer-field">Promised delivery<input type="date" required value={deliveryDate} onChange={event => setDeliveryDate(event.target.value)} /></label>
          <label className="customer-field">Estimate (₹)<input type="number" required min="0" step="0.01" value={estimate} onChange={event => setEstimate(event.target.value)} /></label>
          <label className="customer-field">Metal<select value={metal} onChange={event => { setMetal(event.target.value); setPurity(event.target.value === 'Gold' ? '22K' : event.target.value === 'Silver' ? '925' : '950') }}><option>Gold</option><option>Silver</option><option>Platinum</option></select></label>
          <label className="customer-field">Purity / fineness<input required maxLength={40} placeholder="e.g. 22K or 925" value={purity} onChange={event => setPurity(event.target.value)} /></label>
        </div>
        <label className="customer-field">Work description<textarea required maxLength={2000} rows={3} placeholder="Item, design or fault, and requested work" value={description} onChange={event => setDescription(event.target.value)} /></label>
        <label className="customer-field">Intake notes<textarea maxLength={4000} rows={2} placeholder="Condition, customer instructions, or reference details" value={notes} onChange={event => setNotes(event.target.value)} /></label>
        <p className="erp-muted">The job starts as Received. Assign a karigar and record workshop metal in its job details.</p>
        <div className="erp-actions"><button className="primary-button" type="submit">{pending ? 'Receiving…' : 'Receive job'}</button></div>
      </fieldset>
      {error && <p className="erp-error" role="alert">{error}</p>}
    </form>}
  </section>
}

function HistoryDetails({ entry }: { entry: OrderHistory }) {
  let details: { before?: Partial<ServiceOrder>; after?: Partial<ServiceOrder> } | null = null
  try {
    details = JSON.parse(entry.details) as { before?: Partial<ServiceOrder>; after?: Partial<ServiceOrder> }
  } catch { /* Older audit entries may contain plain text. */ }
    if (details?.after) {
      const after = details.after
      if (!details.before) return <p>Received {after.kind === 'repair' ? 'repair' : 'order'} for {after.customerName || 'customer'}{after.deliveryDate ? ` · promised ${dateLabel(after.deliveryDate)}` : ''}.</p>
      const before = details.before
      const fields: { key: keyof ServiceOrder; label: string; format: (value: unknown) => string }[] = [
        { key: 'status', label: 'Status', format: value => statusNames[value as OrderStatus] || String(value) },
        { key: 'karigarName', label: 'Karigar', format: value => String(value || 'Unassigned') },
        { key: 'deliveryDate', label: 'Promised delivery', format: value => value ? dateLabel(String(value)) : 'Not set' },
        { key: 'estimate', label: 'Estimate', format: value => money(Number(value || 0)) },
        { key: 'issuedWeight', label: 'Issued metal', format: value => weight(Number(value || 0)) },
        { key: 'returnedWeight', label: 'Returned metal', format: value => weight(Number(value || 0)) },
        { key: 'wastageWeight', label: 'Wastage', format: value => weight(Number(value || 0)) },
        { key: 'wage', label: 'Wages accrued', format: value => money(Number(value || 0)) },
        { key: 'notes', label: 'Notes', format: value => String(value || 'None') },
      ]
      const changed = fields.filter(field => before[field.key] !== after[field.key])
      return changed.length ? <dl className="workshop-history-changes">{changed.map(field => <div key={field.key}><dt>{field.label}</dt><dd><span>{field.format(before[field.key])}</span><span aria-label="changed to"> → </span><strong>{field.format(after[field.key])}</strong></dd></div>)}</dl> : <p>Job details saved.</p>
    }
  return <p>{entry.details || 'Job record updated.'}</p>
}

function OrderDetails({ order, karigars, onSaved, onClose }: { order: ServiceOrder; karigars: Karigar[]; onSaved: (order: ServiceOrder) => void; onClose: () => void }) {
  const [status, setStatus] = useState(order.status)
  const [karigarId, setKarigarId] = useState(order.karigarId || '')
  const [issued, setIssued] = useState(String(order.issuedWeight))
  const [returned, setReturned] = useState(String(order.returnedWeight))
  const [wastage, setWastage] = useState(String(order.wastageWeight))
  const [wage, setWage] = useState(String(order.wage))
  const [estimate, setEstimate] = useState(String(order.estimate))
  const [deliveryDate, setDeliveryDate] = useState(order.deliveryDate)
  const [notes, setNotes] = useState(order.notes)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [history, setHistory] = useState<OrderHistory[]>([])
  const [historyError, setHistoryError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const terminal = !isOpen(order)
  const assignmentLocked = order.assignmentLocked || order.issuedWeight > 0
  const remaining = Math.round((Number(issued) - Number(returned) - Number(wastage)) * 1000) / 1000
  useEffect(() => {
    const controller = new AbortController()
    erpRequest<{ history: OrderHistory[] }>(`/api/service-orders/${encodeURIComponent(order.id)}/history`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setHistory(result.history) })
      .catch(failure => { if (!controller.signal.aborted) setHistoryError(errorMessage(failure)) })
      .finally(() => { if (!controller.signal.aborted) setHistoryLoading(false) })
    return () => controller.abort()
  }, [order.id, order.updatedAt, historyAttempt])
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const amounts = [Number(issued), Number(returned), Number(wastage), Number(wage), Number(estimate)]
    if (amounts.some(value => !Number.isFinite(value) || value < 0)) { setError('Enter valid, non-negative weights and amounts.'); return }
    if (remaining < 0) { setError('Returned metal plus wastage cannot exceed issued metal.'); return }
    if (['assigned', 'in_progress', 'ready', 'delivered'].includes(status) && !karigarId) { setError('Choose a karigar for this job status.'); return }
    if (status === 'received' && karigarId) { setError('Choose Assigned status when assigning a karigar.'); return }
    if (assignmentLocked && karigarId !== (order.karigarId || '')) { setError('This job’s karigar cannot change after metal has been issued.'); return }
    if (Number(issued) > 0 && !karigarId) { setError('Choose a karigar before recording issued metal.'); return }
    if (['ready', 'delivered', 'cancelled'].includes(status) && remaining !== 0) { setError('Account for all issued metal as returned metal or wastage before marking the job ready, delivered or cancelled.'); return }
    setPending(true)
    try {
      const result = await erpRequest<{ order: ServiceOrder }>(`/api/service-orders/${encodeURIComponent(order.id)}`, { method: 'PATCH', body: JSON.stringify({ status, karigarId: karigarId || null, issuedWeight: Number(issued), returnedWeight: Number(returned), wastageWeight: Number(wastage), wage: Number(wage), estimate: Number(estimate), deliveryDate, notes: notes.trim() }) })
      onSaved(result.order)
    } catch (failure) { setError(errorMessage(failure)) }
    finally { setPending(false) }
  }
  return <section className="panel erp-section" aria-label={`Details for ${order.reference}`}>
    <div className="panel-header"><div><p className="eyebrow">{order.kind === 'repair' ? 'Repair job' : 'Custom order'}</p><h2>{order.reference}</h2></div><button className="ghost-button" type="button" disabled={pending} onClick={onClose}>Close details</button></div>
    <div className="workshop-detail-heading"><p><strong>{order.customerName}</strong>{order.customerPhone && <span className="erp-muted"> · {order.customerPhone}</span>}</p><span className={`erp-status ${order.status}`}>{statusNames[order.status]}</span></div>
    <p className="workshop-description">{order.description}</p>
    <p className="erp-muted">Material: {order.metal} · {order.purity}. Weights are grams of this metal and purity.</p>
    {terminal && <p className="workshop-note">This {statusNames[order.status].toLowerCase()} job is read only.</p>}
    <form onSubmit={submit}>
      <fieldset disabled={pending || terminal} className="workshop-fieldset">
        <div className="erp-form-grid">
          <label className="customer-field">Job status<select value={status} onChange={event => setStatus(event.target.value as OrderStatus)}>{[order.status, ...nextStatuses[order.status]].map(value => <option key={value} value={value}>{statusNames[value]}</option>)}</select></label>
          <label className="customer-field">Assigned karigar<select value={karigarId} disabled={assignmentLocked} onChange={event => { const value = event.target.value; setKarigarId(value); if (order.status === 'received' && status !== 'cancelled') setStatus(value ? 'assigned' : 'received') }}><option value="">Unassigned</option>{karigars.filter(karigar => karigar.active || karigar.id === order.karigarId).map(karigar => <option key={karigar.id} value={karigar.id}>{karigar.name}{!karigar.active ? ' (inactive)' : ''}</option>)}</select>{assignmentLocked && <small className="erp-muted">Assignment stays locked once metal has been issued.</small>}</label>
          <label className="customer-field">Promised delivery<input required type="date" value={deliveryDate} onChange={event => setDeliveryDate(event.target.value)} /></label>
          <label className="customer-field">Estimate (₹)<input required type="number" min="0" step="0.01" value={estimate} onChange={event => setEstimate(event.target.value)} /></label>
        </div>
        <h3>Metal reconciliation</h3>
        <p className="erp-muted workshop-note">Enter cumulative totals for this job. These records track workshop custody; they do not change inventory stock.</p>
        <div className="erp-form-grid">
          <label className="customer-field">Issued metal (g)<input type="number" required min="0" step="0.001" value={issued} onChange={event => setIssued(event.target.value)} /></label>
          <label className="customer-field">Returned metal (g)<input type="number" required min="0" step="0.001" value={returned} onChange={event => setReturned(event.target.value)} /></label>
          <label className="customer-field">Wastage (g)<input type="number" required min="0" step="0.001" value={wastage} onChange={event => setWastage(event.target.value)} /></label>
          <label className="customer-field">Wages accrued (₹)<input type="number" required min="0" step="0.01" value={wage} onChange={event => setWage(event.target.value)} /><small className="erp-muted">Recorded liability; payment is not recorded here.</small></label>
        </div>
        <p className={`workshop-balance ${remaining < 0 ? 'erp-error' : ''}`}>Unreturned balance: <strong>{weight(Number.isFinite(remaining) ? remaining : 0)}</strong> · {order.metal} {order.purity}</p>
        <label className="customer-field">Job notes<textarea maxLength={4000} rows={3} value={notes} onChange={event => setNotes(event.target.value)} /></label>
        {!terminal && <div className="erp-actions"><button className="primary-button" type="submit">{pending ? 'Saving…' : 'Save job updates'}</button></div>}
      </fieldset>
      {error && <p className="erp-error" role="alert">{error}</p>}
    </form>
    <div className="workshop-history"><h3>Job history</h3>
      {historyLoading && <p className="erp-muted" role="status">Loading job history…</p>}
      {historyError && <div className="erp-error" role="alert"><p>{historyError}</p><button className="ghost-button" type="button" onClick={() => { setHistoryLoading(true); setHistoryError(''); setHistoryAttempt(value => value + 1) }}>Retry job history</button></div>}
      {!historyLoading && !historyError && (history.length ? <ol>{history.map(item => <li key={item.id}><div><strong>{item.action.replaceAll('_', ' ')}</strong><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</time></div><HistoryDetails entry={item} /></li>)}</ol> : <p className="erp-muted">No history entries yet.</p>)}
    </div>
  </section>
}

export function OrdersRepairs({ customers, onOpenCustomers }: { customers: CustomerOption[]; onOpenCustomers?: () => void }) {
  const { orders, karigars, loading, errors, reload, updateOrder } = useWorkshopData()
  const [creating, setCreating] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [kind, setKind] = useState('all')
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [success, setSuccess] = useState('')
  const filtered = useMemo(() => orders.filter(order => (kind === 'all' || kind === order.kind) && (status === 'all' || status === order.status) && (!overdueOnly || isOverdue(order)) && `${order.reference} ${order.customerName} ${order.customerPhone} ${order.description} ${order.karigarName}`.toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || a.deliveryDate.localeCompare(b.deliveryDate)), [orders, kind, status, search, overdueOnly])
  const selected = orders.find(order => order.id === selectedId)
  const clearFilters = () => { setKind('all'); setStatus('all'); setSearch(''); setOverdueOnly(false) }
  const exportJobs = () => downloadCsv(`workshop-jobs-${todayDate()}`, filtered.map(order => ({ Reference: order.reference, Type: order.kind, Customer: order.customerName, Phone: order.customerPhone, Description: order.description, Status: statusNames[order.status], 'Delivery date': order.deliveryDate, Overdue: isOverdue(order) ? 'Yes' : 'No', Karigar: order.karigarName, Metal: order.metal, Purity: order.purity, 'Issued (g)': order.issuedWeight, 'Returned (g)': order.returnedWeight, 'Wastage (g)': order.wastageWeight, 'Balance (g)': balance(order), 'Estimate (INR)': order.estimate, 'Wages accrued (INR)': order.wage, Notes: order.notes })))
  return <div className="page-shell workshop-shell">
    <div className="page-header"><div><p className="eyebrow">Customer commitments & workshop</p><h1>Orders & repairs</h1></div><div className="erp-actions"><button className="ghost-button" type="button" disabled={loading} onClick={() => void reload()}>Refresh</button><button className="primary-button" type="button" onClick={() => { setCreating(true); setSuccess('') }}>Receive job</button></div></div>
    <ReadState loading={loading} errors={errors} reload={reload} />
    {success && <p className="erp-success" role="status">{success}</p>}
    <div className="kpi-grid">
      <div className="stat-card gold"><span>Open jobs</span><strong>{orders.filter(isOpen).length}</strong><small>Orders and repairs awaiting delivery</small></div>
      <div className="stat-card warning"><span>Overdue delivery</span><strong>{orders.filter(isOverdue).length}</strong><small>Promised date has passed</small></div>
      <div className="stat-card"><span>Ready for collection</span><strong>{orders.filter(order => order.status === 'ready').length}</strong><small>Contact the customer for collection</small></div>
      <div className="stat-card"><span>Unassigned open jobs</span><strong>{orders.filter(order => isOpen(order) && !order.karigarId).length}</strong><small>Assign work in job details</small></div>
    </div>
    {creating && <NewOrder customers={customers} onOpenCustomers={onOpenCustomers} onCancel={() => setCreating(false)} onSaved={order => { updateOrder(order); setCreating(false); setSelectedId(order.id); setSuccess(`${order.reference} received successfully.`) }} />}
    <section className="panel erp-section"><h2>Job board</h2><p className="erp-muted">Select a stage to filter the job register.</p><div className="workshop-board">{statuses.slice(0, 4).map(value => <button key={value} type="button" className={`workshop-stage ${status === value ? 'active' : ''}`} aria-pressed={status === value} onClick={() => setStatus(status === value ? 'all' : value)}><span>{statusNames[value]}</span><strong>{orders.filter(order => order.status === value).length}</strong></button>)}</div></section>
    <section className="panel erp-section">
      <div className="panel-header"><h2>Job register <small className="erp-muted">({filtered.length})</small></h2><button className="ghost-button" type="button" disabled={!filtered.length || loading || errors.length > 0} onClick={exportJobs}>Export visible jobs CSV</button></div>
      <div className="erp-toolbar">
        <label className="customer-field workshop-search">Search jobs<input type="search" placeholder="Reference, customer, description or karigar" value={search} onChange={event => setSearch(event.target.value)} /></label>
        <label className="customer-field">Type<select value={kind} onChange={event => setKind(event.target.value)}><option value="all">All work</option><option value="order">Custom orders</option><option value="repair">Repairs</option></select></label>
        <label className="customer-field">Status<select value={status} onChange={event => setStatus(event.target.value)}><option value="all">All statuses</option>{statuses.map(value => <option key={value} value={value}>{statusNames[value]}</option>)}</select></label>
        <label className="workshop-check"><input type="checkbox" checked={overdueOnly} onChange={event => setOverdueOnly(event.target.checked)} />Overdue only</label>
      </div>
      {filtered.length ? <div className="erp-table-scroll"><table className="data-table workshop-table"><thead><tr><th>Job / customer</th><th>Work</th><th>Due / status</th><th>Karigar</th><th>Estimate</th><th>Action</th></tr></thead><tbody>{filtered.map(order => <tr key={order.id} className={selectedId === order.id ? 'workshop-selected' : ''}><td><strong>{order.reference}</strong><small>{order.customerName}</small></td><td><span>{order.kind === 'repair' ? 'Repair' : 'Custom order'}</span><small className="workshop-truncate" title={order.description}>{order.description}</small></td><td><span>{dateLabel(order.deliveryDate)}</span><small><span className={`erp-status ${order.status}`}>{statusNames[order.status]}</span>{isOverdue(order) && <span className="workshop-overdue"> Overdue</span>}</small></td><td>{order.karigarName || <span className="erp-muted">Unassigned</span>}<small>{order.metal} · {order.purity}</small></td><td>{money(order.estimate)}</td><td><button className="ghost-button" type="button" aria-pressed={selectedId === order.id} aria-label={`Open ${order.reference}`} onClick={() => { setSelectedId(order.id); setSuccess('') }}>View job</button></td></tr>)}</tbody></table></div> : !loading && !errors.length && <div className="empty-state"><p>{orders.length ? 'No jobs match these filters.' : 'Receive your first order or repair to track the customer promise, workshop work and collection.'}</p><button className="primary-button" type="button" onClick={orders.length ? clearFilters : () => setCreating(true)}>{orders.length ? 'Clear filters' : 'Receive first job'}</button></div>}
    </section>
    {selected && <OrderDetails key={`${selected.id}-${selected.updatedAt}`} order={selected} karigars={karigars} onClose={() => setSelectedId(null)} onSaved={order => { updateOrder(order); setSuccess(`${order.reference} updated successfully.`) }} />}
  </div>
}

function KarigarForm({ karigar, onSaved, onCancel }: { karigar?: Karigar; onSaved: (karigar: Karigar) => void; onCancel: () => void }) {
  const [name, setName] = useState(karigar?.name || '')
  const [phone, setPhone] = useState(karigar?.phone || '')
  const [specialty, setSpecialty] = useState(karigar?.specialty || '')
  const [active, setActive] = useState(karigar?.active ?? true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    if (!name.trim()) { setError('Enter the karigar name.'); return }
    setPending(true)
    try {
      const result = await erpRequest<{ karigar: Karigar }>(karigar ? `/api/karigars/${encodeURIComponent(karigar.id)}` : '/api/karigars', { method: karigar ? 'PATCH' : 'POST', body: JSON.stringify({ name: name.trim(), phone: phone.trim(), specialty: specialty.trim(), ...(karigar ? { active } : {}) }) })
      onSaved(result.karigar)
    } catch (failure) { setError(errorMessage(failure)) }
    finally { setPending(false) }
  }
  return <section className="panel erp-section"><div className="panel-header"><h2>{karigar ? 'Edit karigar' : 'Add a karigar'}</h2><button className="ghost-button" type="button" disabled={pending} onClick={onCancel}>Close form</button></div><form onSubmit={submit}><fieldset className="workshop-fieldset" disabled={pending}>
    <div className="erp-form-grid"><label className="customer-field">Karigar name<input required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label><label className="customer-field">Phone<input type="tel" maxLength={30} value={phone} onChange={event => setPhone(event.target.value)} /></label><label className="customer-field">Specialty<input maxLength={120} placeholder="e.g. stone setting, repairs or casting" value={specialty} onChange={event => setSpecialty(event.target.value)} /></label>{karigar && <label className="customer-field">Availability<select value={active ? 'active' : 'inactive'} onChange={event => setActive(event.target.value === 'active')}><option value="active">Active</option><option value="inactive">Inactive</option></select><small className="erp-muted">Inactive karigars are excluded from new assignments. Existing jobs remain linked.</small></label>}</div>
    <button className="primary-button" type="submit">{pending ? 'Saving…' : karigar ? 'Save karigar' : 'Add karigar'}</button>
    </fieldset>{error && <p className="erp-error" role="alert">{error}</p>}</form></section>
}

type MaterialGroup = { metal: string; purity: string; issued: number; returned: number; wastage: number; balance: number }
function materialGroups(orders: ServiceOrder[]): MaterialGroup[] {
  const groups = new Map<string, MaterialGroup>()
  for (const order of orders) {
    if (!order.issuedWeight && !order.returnedWeight && !order.wastageWeight) continue
    const key = JSON.stringify([order.metal, order.purity])
    const group = groups.get(key) || { metal: order.metal, purity: order.purity, issued: 0, returned: 0, wastage: 0, balance: 0 }
    group.issued += order.issuedWeight
    group.returned += order.returnedWeight
    group.wastage += order.wastageWeight
    group.balance += balance(order)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => a.metal.localeCompare(b.metal) || a.purity.localeCompare(b.purity))
}

export function Karigars() {
  const { orders, karigars, loading, errors, reload, updateKarigar } = useWorkshopData()
  const [search, setSearch] = useState('')
  const [availability, setAvailability] = useState('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [creating, setCreating] = useState(false)
  const [success, setSuccess] = useState('')
  const filtered = karigars.filter(karigar => (availability === 'all' || karigar.active === (availability === 'active')) && `${karigar.name} ${karigar.phone} ${karigar.specialty}`.toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => a.name.localeCompare(b.name))
  const selected = karigars.find(karigar => karigar.id === selectedId)
  const assignedOrders = orders.filter(order => order.karigarId === selectedId).sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || a.deliveryDate.localeCompare(b.deliveryDate))
  const groups = materialGroups(assignedOrders)
  const totalWages = orders.filter(order => order.karigarId).reduce((sum, order) => sum + order.wage, 0)
  const exportKarigars = () => downloadCsv(`karigar-ledger-${todayDate()}`, filtered.flatMap(karigar => {
    const jobs = orders.filter(order => order.karigarId === karigar.id)
    const material = materialGroups(jobs)
    const rows = material.length ? material : [{ metal: '', purity: '', issued: 0, returned: 0, wastage: 0, balance: 0 }]
    return rows.map(group => ({ Karigar: karigar.name, Phone: karigar.phone, Specialty: karigar.specialty, Availability: karigar.active ? 'Active' : 'Inactive', 'Open jobs': jobs.filter(isOpen).length, 'Overdue jobs': jobs.filter(isOverdue).length, Metal: group.metal, Purity: group.purity, 'Issued (g)': group.issued, 'Returned (g)': group.returned, 'Wastage (g)': group.wastage, 'Balance (g)': group.balance, 'Wages accrued (INR, repeated per metal row)': jobs.reduce((sum, order) => sum + order.wage, 0) }))
  }))
  return <div className="page-shell workshop-shell">
    <div className="page-header"><div><p className="eyebrow">Workshop partners & metal custody</p><h1>Karigars</h1></div><div className="erp-actions"><button className="ghost-button" type="button" disabled={loading} onClick={() => void reload()}>Refresh</button><button className="primary-button" type="button" onClick={() => { setCreating(true); setEditing(false); setSuccess('') }}>Add karigar</button></div></div>
    <ReadState loading={loading} errors={errors} reload={reload} />
    {success && <p className="erp-success" role="status">{success}</p>}
    <div className="kpi-grid"><div className="stat-card gold"><span>Active karigars</span><strong>{karigars.filter(karigar => karigar.active).length}</strong><small>Available for new assignments</small></div><div className="stat-card"><span>Assigned open jobs</span><strong>{orders.filter(order => isOpen(order) && order.karigarId).length}</strong><small>Across workshop partners</small></div><div className="stat-card warning"><span>Overdue assigned jobs</span><strong>{orders.filter(order => isOverdue(order) && order.karigarId).length}</strong><small>Follow up on the promised delivery</small></div><div className="stat-card"><span>Wages accrued</span><strong className="workshop-currency">{money(totalWages)}</strong><small>Cumulative recorded wages; no payments tracked</small></div></div>
    {creating && <KarigarForm onCancel={() => setCreating(false)} onSaved={karigar => { updateKarigar(karigar); setCreating(false); setSelectedId(karigar.id); setSuccess(`${karigar.name} added successfully.`) }} />}
    {editing && selected && <KarigarForm key={selected.id} karigar={selected} onCancel={() => setEditing(false)} onSaved={karigar => { updateKarigar(karigar); setEditing(false); setSuccess(`${karigar.name} updated successfully.`) }} />}
    <section className="panel erp-section"><div className="panel-header"><h2>Workshop directory <small className="erp-muted">({filtered.length})</small></h2><button className="ghost-button" type="button" disabled={!filtered.length || loading || errors.length > 0} onClick={exportKarigars}>Export visible ledger CSV</button></div>
      <div className="erp-toolbar"><label className="customer-field workshop-search">Search karigars<input type="search" placeholder="Name, phone or specialty" value={search} onChange={event => setSearch(event.target.value)} /></label><label className="customer-field">Availability<select value={availability} onChange={event => setAvailability(event.target.value)}><option value="all">All karigars</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label></div>
      {filtered.length ? <div className="erp-table-scroll"><table className="data-table workshop-table"><thead><tr><th>Karigar</th><th>Availability</th><th>Open / overdue jobs</th><th>Wages accrued</th><th>Action</th></tr></thead><tbody>{filtered.map(karigar => { const jobs = orders.filter(order => order.karigarId === karigar.id); return <tr key={karigar.id} className={karigar.id === selectedId ? 'workshop-selected' : ''}><td><strong>{karigar.name}</strong><small>{karigar.specialty || 'Specialty not recorded'}{karigar.phone && ` · ${karigar.phone}`}</small></td><td><span className={`erp-status ${karigar.active ? 'active' : 'cancelled'}`}>{karigar.active ? 'Active' : 'Inactive'}</span></td><td>{jobs.filter(isOpen).length} open{jobs.some(isOverdue) && <small className="workshop-overdue">{jobs.filter(isOverdue).length} overdue</small>}</td><td>{money(jobs.reduce((sum, order) => sum + order.wage, 0))}</td><td><button className="ghost-button" type="button" aria-label={`View ledger for ${karigar.name}`} aria-pressed={selectedId === karigar.id} onClick={() => { setSelectedId(karigar.id); setEditing(false); setSuccess('') }}>View ledger</button></td></tr> })}</tbody></table></div> : !loading && !errors.length && <div className="empty-state"><p>{karigars.length ? 'No karigars match these filters.' : 'Add your first karigar, then assign customer jobs in Orders & repairs.'}</p><button className="primary-button" type="button" onClick={karigars.length ? () => { setSearch(''); setAvailability('all') } : () => setCreating(true)}>{karigars.length ? 'Clear filters' : 'Add first karigar'}</button></div>}
    </section>
    {selected && <section className="panel erp-section"><div className="panel-header"><div><p className="eyebrow">Karigar ledger</p><h2>{selected.name}</h2><p className="erp-muted">{selected.specialty || 'Specialty not recorded'}{selected.phone && ` · ${selected.phone}`}</p></div><div className="erp-actions"><button className="ghost-button" type="button" onClick={() => { setEditing(true); setCreating(false) }}>Edit karigar</button><button className="ghost-button" type="button" onClick={() => { setSelectedId(null); setEditing(false) }}>Close ledger</button></div></div>
      <h3>Metal custody by metal and purity</h3><p className="erp-muted workshop-note">Cumulative job records in grams. Inventory stock is unchanged. Each material is reconciled separately.</p>
      {groups.length ? <div className="erp-table-scroll"><table className="data-table workshop-table"><thead><tr><th>Metal / purity</th><th>Issued</th><th>Returned</th><th>Wastage</th><th>Unreturned balance</th></tr></thead><tbody>{groups.map(group => <tr key={JSON.stringify([group.metal, group.purity])}><td>{group.metal} · {group.purity}</td><td>{weight(group.issued)}</td><td>{weight(group.returned)}</td><td>{weight(group.wastage)}</td><td><strong>{weight(group.balance)}</strong></td></tr>)}</tbody></table></div> : <p className="empty-state">No metal has been issued to this karigar. Record issued metal in the assigned job details.</p>}
      <div className="workshop-ledger-summary"><span>Wages accrued across these jobs</span><strong>{money(assignedOrders.reduce((sum, order) => sum + order.wage, 0))}</strong><small className="erp-muted">These are cumulative accrued wages, not a payment or outstanding-payables ledger.</small></div>
      <h3>Assigned jobs</h3><p className="erp-muted workshop-note">Assign work and update job progress in Orders & repairs.</p>
      {assignedOrders.length ? <div className="erp-table-scroll"><table className="data-table workshop-table"><thead><tr><th>Job / customer</th><th>Promised delivery</th><th>Status</th><th>Material / balance</th><th>Wages accrued</th></tr></thead><tbody>{assignedOrders.map(order => <tr key={order.id}><td><strong>{order.reference}</strong><small>{order.customerName} · {order.kind === 'repair' ? 'Repair' : 'Order'}</small><small className="workshop-truncate" title={order.description}>{order.description}</small></td><td>{dateLabel(order.deliveryDate)}{isOverdue(order) && <small className="workshop-overdue">Overdue</small>}</td><td><span className={`erp-status ${order.status}`}>{statusNames[order.status]}</span></td><td>{order.metal} · {order.purity}<small>{weight(balance(order))} unreturned</small></td><td>{money(order.wage)}</td></tr>)}</tbody></table></div> : <p className="empty-state">No jobs assigned yet. Open a received job in Orders & repairs and choose {selected.name} as its karigar.</p>}
    </section>}
  </div>
}
