import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { dateLabel, downloadCsv, erpRequest, money, todayDate } from './erp-api'
import type { CustomerOption, SavingsScheme } from './erp-api'
import './SavingsSchemes.css'

type Props = {
  customers: CustomerOption[]
  onCustomerLedgerChanged: () => void | Promise<void>
  onOpenCustomers?: () => void
}

type PlanDraft = { customerId: string; name: string; monthlyAmount: string; months: string; bonusAmount: string; startDate: string }
const emptyPlan = (): PlanDraft => ({ customerId: '', name: '', monthlyAmount: '', months: '11', bonusAmount: '0', startDate: todayDate() })
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.'
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '1900-01-01' && value <= '2200-12-31' && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
const validMoney = (value: string, allowZero = false) => /^\d+(?:\.\d{1,2})?$/.test(value) && Number.isFinite(Number(value)) && Number(value) <= 1_000_000_000 && Number.isSafeInteger(Math.round(Number(value) * 100)) && (allowZero ? Number(value) >= 0 : Number(value) > 0)

// Anchor every installment to the original day, including plans starting on the 29th–31st.
function addMonths(value: string, months: number) {
  if (!validDate(value) || !Number.isInteger(months)) return ''
  const [year, month, day] = value.split('-').map(Number)
  const target = new Date(Date.UTC(year, month - 1 + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(day, lastDay))
  return target.toISOString().slice(0, 10)
}

export function SavingsSchemes({ customers, onCustomerLedgerChanged, onOpenCustomers }: Props) {
  const [schemes, setSchemes] = useState<SavingsScheme[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [draft, setDraft] = useState<PlanDraft>(emptyPlan)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState<'create' | 'payment' | 'redeem' | null>(null)
  const busyRef = useRef(false)
  const requestVersion = useRef(0)
  const [installment, setInstallment] = useState('')
  const [paymentReference, setPaymentReference] = useState('')
  const [paymentDate, setPaymentDate] = useState(todayDate)
  const [redemptionReference, setRedemptionReference] = useState('')
  const [confirmRedemption, setConfirmRedemption] = useState(false)
  const today = todayDate()

  const loadSchemes = useCallback(async (preferredId?: string) => {
    const version = ++requestVersion.current
    setLoading(true)
    setLoadError('')
    try {
      const payload = await erpRequest<{ schemes: SavingsScheme[] }>('/api/savings-schemes')
      if (version !== requestVersion.current) return
      setSchemes(payload.schemes)
      setSelectedId(current => {
        const preferred = preferredId ?? current
        return payload.schemes.some(scheme => scheme.id === preferred) ? preferred : payload.schemes[0]?.id ?? ''
      })
    } catch (loadFailure) {
      if (version === requestVersion.current) setLoadError(messageOf(loadFailure))
    } finally {
      if (version === requestVersion.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const version = ++requestVersion.current
    void erpRequest<{ schemes: SavingsScheme[] }>('/api/savings-schemes', { signal: controller.signal }).then(payload => {
      if (version !== requestVersion.current) return
      setSchemes(payload.schemes)
      setSelectedId(payload.schemes[0]?.id ?? '')
    }).catch(loadFailure => {
      if (version === requestVersion.current && !controller.signal.aborted) setLoadError(messageOf(loadFailure))
    }).finally(() => {
      if (version === requestVersion.current) setLoading(false)
    })
    return () => { controller.abort(); requestVersion.current += 1 }
  }, [])

  useEffect(() => {
    const onDataChanged = () => { void loadSchemes() }
    window.addEventListener('tijori:data-changed', onDataChanged)
    return () => window.removeEventListener('tijori:data-changed', onDataChanged)
  }, [loadSchemes])

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return schemes.filter(scheme => (
      (status === 'all' || (status === 'overdue' ? scheme.overdue && scheme.status !== 'redeemed' : scheme.status === status))
      && (!term || [scheme.reference, scheme.name, scheme.customerName, scheme.customerPhone].some(value => value.toLowerCase().includes(term)))
    ))
  }, [schemes, search, status])

  const selected = schemes.find(scheme => scheme.id === selectedId)
  const unpaid = selected ? Array.from({ length: selected.months }, (_, index) => index + 1).filter(number => !selected.payments.some(payment => payment.installment === number)) : []
  const chosenInstallment = unpaid.includes(Number(installment)) ? installment : String(unpaid[0] ?? '')
  const canRedeem = Boolean(selected && selected.status !== 'redeemed' && selected.paidInstallments === selected.months && selected.maturityDate <= today)
  const totals = useMemo(() => ({
    active: schemes.filter(scheme => scheme.status === 'active').length,
    collected: schemes.reduce((sum, scheme) => sum + scheme.totalPaid, 0),
    overdue: schemes.filter(scheme => scheme.overdue && scheme.status !== 'redeemed').length,
    matured: schemes.filter(scheme => scheme.status === 'matured' && scheme.paidInstallments === scheme.months).length,
  }), [schemes])
  const previewValid = validMoney(draft.monthlyAmount) && /^\d+$/.test(draft.months) && Number(draft.months) >= 1 && Number(draft.months) <= 60 && validMoney(draft.bonusAmount, true) && validDate(draft.startDate)
  const planSavings = previewValid ? Number(draft.monthlyAmount) * Number(draft.months) : 0
  const previewMaturity = previewValid ? addMonths(draft.startDate, Number(draft.months)) : ''

  function selectScheme(id: string) {
    if (busyRef.current) return
    setSelectedId(id)
    setInstallment('')
    setPaymentReference('')
    setPaymentDate(todayDate())
    setRedemptionReference('')
    setConfirmRedemption(false)
    setError('')
  }

  function begin(action: NonNullable<typeof busy>) {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(action)
    setError('')
    setSuccess('')
    return true
  }

  function end() {
    busyRef.current = false
    setBusy(null)
  }

  function keepSavedScheme(scheme?: SavingsScheme) {
    if (!scheme) return
    setSchemes(current => current.some(item => item.id === scheme.id) ? current.map(item => item.id === scheme.id ? scheme : item) : [scheme, ...current])
    setSelectedId(scheme.id)
  }

  async function createPlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    if (!customers.some(customer => customer.id === draft.customerId)) { setError('Choose an existing customer for this plan.'); return }
    if (!draft.name.trim()) { setError('Enter a scheme name.'); return }
    if (!validMoney(draft.monthlyAmount)) { setError('Monthly amount must be from ₹0.01 to ₹1,000,000,000 with up to two decimal places.'); return }
    if (!/^\d+$/.test(draft.months) || Number(draft.months) < 1 || Number(draft.months) > 60) { setError('Enter a whole number of months from 1 to 60.'); return }
    if (!validMoney(draft.bonusAmount, true)) { setError('Bonus must be from ₹0 to ₹1,000,000,000 with up to two decimal places.'); return }
    if (!validDate(draft.startDate)) { setError('Enter a valid start date between 1900 and 2200.'); return }
    if (addMonths(draft.startDate, Number(draft.months)) > '2200-12-31') { setError('The plan must mature on or before 31 December 2200. Choose an earlier start date.'); return }
    if (!begin('create')) return
    try {
      const result = await erpRequest<{ scheme?: SavingsScheme }>('/api/savings-schemes', {
        method: 'POST', body: JSON.stringify({ ...draft, name: draft.name.trim(), monthlyAmount: Number(draft.monthlyAmount), months: Number(draft.months), bonusAmount: Number(draft.bonusAmount) }),
      })
      keepSavedScheme(result.scheme)
      setDraft(emptyPlan())
      setSearch('')
      setStatus('all')
      setSuccess('Savings plan created. Record each installment when the customer pays.')
      await loadSchemes(result.scheme?.id)
    } catch (createFailure) { setError(messageOf(createFailure)) }
    finally { end() }
  }

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current || !selected) return
    if (selected.status === 'redeemed' || !unpaid.includes(Number(chosenInstallment))) { setError('Choose an unpaid installment.'); return }
    if (!paymentReference.trim()) { setError('Enter a receipt reference for this collection.'); return }
    if (!validDate(paymentDate) || paymentDate > today || paymentDate < selected.startDate) { setError('Collection date must be on or after the plan start and no later than today.'); return }
    if (!begin('payment')) return
    try {
      const result = await erpRequest<{ scheme?: SavingsScheme }>(`/api/savings-schemes/${selected.id}/payments`, {
        method: 'POST', body: JSON.stringify({ installment: Number(chosenInstallment), reference: paymentReference.trim(), paidAt: paymentDate }),
      })
      keepSavedScheme(result.scheme)
      setPaymentReference('')
      setInstallment('')
      setSuccess(`Collected ${money(selected.monthlyAmount)} for installment ${chosenInstallment} of ${selected.reference}.`)
      await loadSchemes(selected.id)
    } catch (paymentFailure) { setError(messageOf(paymentFailure)) }
    finally { end() }
  }

  function reviewTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canRedeem || busyRef.current) return
    if (!redemptionReference.trim()) { setError('Enter a transfer reference.'); return }
    setError('')
    setConfirmRedemption(true)
  }

  async function redeemPlan() {
    if (!selected || !canRedeem || !confirmRedemption || !redemptionReference.trim() || !begin('redeem')) return
    try {
      const result = await erpRequest<{ scheme?: SavingsScheme }>(`/api/savings-schemes/${selected.id}/redeem`, {
        method: 'POST', body: JSON.stringify({ reference: redemptionReference.trim() }),
      })
      keepSavedScheme(result.scheme)
      setConfirmRedemption(false)
      setRedemptionReference('')
      setSuccess(`${money(selected.redemptionValue)} credited to ${selected.customerName}'s account. The credit settles existing dues; any remainder is available as an advance.`)
      await loadSchemes(selected.id)
      try { await onCustomerLedgerChanged() }
      catch { setLoadError('The transfer was saved. Customer balances could not refresh; refresh the Customers page to see the credit.') }
    } catch (redemptionFailure) { setError(messageOf(redemptionFailure)) }
    finally { end() }
  }

  function exportSchemes() {
    downloadCsv(`savings-schemes-${today}`, filtered.map(scheme => ({
      'Scheme reference': scheme.reference, Customer: scheme.customerName, Phone: scheme.customerPhone,
      'Plan name': scheme.name, Status: scheme.status, 'Monthly amount': scheme.monthlyAmount,
      Months: scheme.months, 'Paid installments': scheme.paidInstallments, 'Collected savings': scheme.totalPaid,
      'Expected bonus': scheme.bonusAmount, 'Expected maturity value': scheme.monthlyAmount * scheme.months + scheme.bonusAmount,
      'Start date': scheme.startDate, 'Maturity date': scheme.maturityDate, 'Next due date': scheme.nextDueDate ?? '',
      Overdue: scheme.overdue ? 'Yes' : 'No', 'Transfer reference': scheme.redemptionReference ?? '', 'Transferred at': scheme.redeemedAt ?? '',
    })))
  }

  return (
    <div className="page-shell savings-schemes">
      <header className="page-header">
        <div><p className="eyebrow">Customer savings</p><h1>Savings schemes</h1><p className="erp-muted">Collect monthly installments and credit matured savings to customer accounts.</p></div>
        <button className="ghost-button" type="button" onClick={() => void loadSchemes()} disabled={loading || Boolean(busy)}>{loading ? 'Refreshing…' : 'Refresh'}</button>
      </header>

      <div className="kpi-grid" aria-label="Savings scheme summary">
        <article className="stat-card gold"><span>Active plans</span><strong>{totals.active}</strong><small>Plans still collecting or awaiting maturity</small></article>
        <article className="stat-card"><span>Collected savings</span><strong>{money(totals.collected)}</strong><small>Recorded installments across all plans</small></article>
        <article className="stat-card warning"><span>Overdue plans</span><strong>{totals.overdue}</strong><small>Unpaid installments past their due date</small></article>
        <article className="stat-card"><span>Ready to transfer</span><strong>{totals.matured}</strong><small>Fully paid plans at maturity</small></article>
      </div>

      {loadError && <div className="erp-error scheme-notice" role="alert"><span>{loadError}</span><button className="ghost-button" type="button" disabled={loading || Boolean(busy)} onClick={() => void loadSchemes()}>Retry refresh</button></div>}
      {error && <p className="erp-error" role="alert">{error}</p>}
      {success && <p className="erp-success" role="status">{success}</p>}

      <section className="panel erp-section" aria-labelledby="new-scheme-heading">
        <div className="panel-header"><div><h2 id="new-scheme-heading">Start a savings plan</h2><p className="erp-muted">Set a fixed monthly contribution and a bonus payable at maturity.</p></div></div>
        {!customers.length ? <div className="scheme-empty"><p className="erp-muted">Add a customer before opening their savings plan.</p>{onOpenCustomers && <button className="primary-button" type="button" onClick={onOpenCustomers}>Add a customer</button>}</div> : (
          <form onSubmit={createPlan}>
            <fieldset disabled={Boolean(busy)} className="scheme-fieldset erp-form-grid">
              <label>Customer<select required value={draft.customerId} onChange={event => setDraft({ ...draft, customerId: event.target.value })}><option value="">Choose customer</option>{customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}{customer.phone ? ` · ${customer.phone}` : ''}</option>)}</select></label>
              <label>Plan name<input required maxLength={160} value={draft.name} placeholder="Gold savings plan" onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
              <label>Monthly amount (₹)<input required type="number" min="0.01" max="1000000000" step="0.01" value={draft.monthlyAmount} onChange={event => setDraft({ ...draft, monthlyAmount: event.target.value })} /></label>
              <label>Number of months<input required type="number" min="1" max="60" step="1" value={draft.months} onChange={event => setDraft({ ...draft, months: event.target.value })} /></label>
              <label>Bonus at maturity (₹)<input required type="number" min="0" max="1000000000" step="0.01" value={draft.bonusAmount} onChange={event => setDraft({ ...draft, bonusAmount: event.target.value })} /></label>
              <label>Start date<input required type="date" min="1900-01-01" max="2200-12-31" value={draft.startDate} onChange={event => setDraft({ ...draft, startDate: event.target.value })} /></label>
            </fieldset>
            <div className="scheme-plan-preview">
              <p>{previewValid ? <><strong>{money(planSavings)}</strong> customer contributions + <strong>{money(Number(draft.bonusAmount))}</strong> projected bonus = <strong>{money(planSavings + Number(draft.bonusAmount))}</strong> at maturity on {dateLabel(previewMaturity)}.</> : 'Enter plan details to preview total contributions, bonus, and maturity.'}</p>
              <button className="primary-button" type="submit" disabled={Boolean(busy)}>{busy === 'create' ? 'Creating plan…' : 'Create savings plan'}</button>
            </div>
            <p className="erp-muted scheme-help">The first installment is due on the start date. The plan matures after the full term; the bonus is not a collection receipt.</p>
          </form>
        )}
      </section>

      <section className="panel erp-section" aria-labelledby="scheme-register-heading" aria-busy={loading}>
        <div className="panel-header"><div><h2 id="scheme-register-heading">Scheme register</h2><p className="erp-muted">Select a plan to view receipts and collect an installment.</p></div><button className="ghost-button" type="button" onClick={exportSchemes} disabled={!filtered.length || loading}>Export CSV</button></div>
        <div className="erp-toolbar scheme-filters">
          <label>Search plans<input type="search" value={search} placeholder="Customer, phone, plan or reference" onChange={event => setSearch(event.target.value)} /></label>
          <label>Plan status<select value={status} onChange={event => setStatus(event.target.value)}><option value="all">All plans</option><option value="active">Active</option><option value="overdue">Overdue</option><option value="matured">Matured</option><option value="redeemed">Transferred</option></select></label>
          <span className="erp-muted">{filtered.length} of {schemes.length} plans</span>
        </div>
        {loading && !schemes.length ? <p className="scheme-empty erp-muted" role="status">Loading savings plans…</p> : !schemes.length ? <p className="scheme-empty erp-muted">{loadError ? 'Savings plans could not be loaded. Retry refresh to continue.' : 'No savings plans yet. Create the first plan above.'}</p> : (
          <div className="erp-workspace">
            <div className="erp-card-list scheme-list" aria-label="Savings plans">
              {!filtered.length && <p className="scheme-empty erp-muted">No plans match this search or status.</p>}
              {filtered.map(scheme => <button key={scheme.id} type="button" className={`scheme-list-card ${selectedId === scheme.id ? 'selected' : ''}`} aria-pressed={selectedId === scheme.id} disabled={Boolean(busy)} onClick={() => selectScheme(scheme.id)}>
                <div className="scheme-card-top"><strong>{scheme.customerName}</strong><span className={`erp-status ${scheme.status}`}>{scheme.status === 'redeemed' ? 'Transferred' : scheme.status}</span></div>
                <span>{scheme.name}</span><small className="erp-muted">{scheme.reference} · {scheme.paidInstallments}/{scheme.months} installments</small>
                <div className="scheme-card-bottom"><strong>{money(scheme.totalPaid)} saved</strong><small className={scheme.overdue && scheme.status !== 'redeemed' ? 'scheme-overdue' : 'erp-muted'}>{scheme.overdue && scheme.status !== 'redeemed' ? 'Overdue' : `Matures ${dateLabel(scheme.maturityDate)}`}</small></div>
              </button>)}
            </div>

            {selected && <article className="erp-details scheme-details" aria-labelledby="scheme-detail-heading">
              {!filtered.some(scheme => scheme.id === selected.id) && <p className="erp-muted scheme-help">The selected plan is outside the current filter.</p>}
              <div className="panel-header"><div><p className="eyebrow">{selected.reference}</p><h2 id="scheme-detail-heading">{selected.name}</h2><p className="erp-muted">{selected.customerName}{selected.customerPhone ? ` · ${selected.customerPhone}` : ''}</p></div><span className={`erp-status ${selected.status}`}>{selected.status === 'redeemed' ? 'Transferred' : selected.status}</span></div>
              <div className="scheme-progress"><label htmlFor="scheme-collection-progress">{selected.paidInstallments} of {selected.months} installments collected</label><progress id="scheme-collection-progress" value={selected.paidInstallments} max={selected.months} /></div>
              <dl className="scheme-facts">
                <div><dt>Monthly contribution</dt><dd>{money(selected.monthlyAmount)}</dd></div>
                <div><dt>Collected savings</dt><dd>{money(selected.totalPaid)}</dd></div>
                <div><dt>Remaining contributions</dt><dd>{money(Math.max(0, selected.monthlyAmount * selected.months - selected.totalPaid))}</dd></div>
                <div><dt>Expected bonus</dt><dd>{money(selected.bonusAmount)}</dd></div>
                <div><dt>Start date</dt><dd>{dateLabel(selected.startDate)}</dd></div>
                <div><dt>Maturity date</dt><dd>{dateLabel(selected.maturityDate)}</dd></div>
                <div><dt>Expected maturity value</dt><dd>{money(selected.monthlyAmount * selected.months + selected.bonusAmount)}</dd></div>
                <div><dt>Next unpaid installment</dt><dd className={selected.overdue && selected.status !== 'redeemed' ? 'scheme-overdue' : ''}>{selected.status === 'redeemed' ? 'Plan transferred' : selected.nextDueDate ? <>{dateLabel(selected.nextDueDate)}{selected.overdue ? ' · Overdue' : ''}</> : 'All installments collected'}</dd></div>
              </dl>

              {selected.status !== 'redeemed' && unpaid.length > 0 && <section className="scheme-detail-section" aria-labelledby="collect-installment-heading">
                <h3 id="collect-installment-heading">Collect installment</h3><p className="erp-muted scheme-help">Each collection is fixed at {money(selected.monthlyAmount)}. Use a unique receipt reference.</p>
                {selected.startDate > today && <p className="scheme-overdue scheme-help">Collections open on {dateLabel(selected.startDate)}.</p>}
                <form onSubmit={recordPayment}>
                  <fieldset disabled={Boolean(busy) || selected.startDate > today} className="scheme-fieldset erp-form-grid">
                    <label>Unpaid installment<select required value={chosenInstallment} onChange={event => setInstallment(event.target.value)}>{unpaid.map(number => <option key={number} value={number}>#{number} · Due {dateLabel(addMonths(selected.startDate, number - 1))}</option>)}</select></label>
                    <label>Collection date<input required type="date" min={selected.startDate} max={today} value={paymentDate} onChange={event => setPaymentDate(event.target.value)} /></label>
                    <label className="scheme-form-wide">Receipt reference<input required maxLength={100} value={paymentReference} placeholder="e.g. RCPT-2026-001" onChange={event => setPaymentReference(event.target.value)} /></label>
                  </fieldset>
                  <button className="primary-button scheme-submit" type="submit" disabled={Boolean(busy) || selected.startDate > today}>{busy === 'payment' ? 'Saving collection…' : `Record ${money(selected.monthlyAmount)} collection`}</button>
                </form>
              </section>}

              <section className="scheme-detail-section" aria-labelledby="scheme-transfer-heading">
                <h3 id="scheme-transfer-heading">Transfer at maturity</h3>
                {selected.status === 'redeemed' ? <div className="scheme-transfer-complete"><p><strong>{money(selected.redemptionValue)}</strong> credited to {selected.customerName}'s account.</p><p className="erp-muted">This credit settles existing dues; any remainder becomes an advance for future purchases.</p><p className="erp-muted">Reference: {selected.redemptionReference}{selected.redeemedAt ? ` · ${dateLabel(selected.redeemedAt)}` : ''}</p></div> : <>
                  <p className="erp-muted scheme-help">Full collection and maturity are required. The transfer credits collected savings and the bonus to this customer's account, settles existing dues, and leaves any remainder as an advance for future purchases.</p>
                  {!canRedeem && <p className="scheme-help">{unpaid.length ? `${unpaid.length} installment${unpaid.length === 1 ? '' : 's'} still unpaid. ` : ''}{selected.maturityDate > today ? `Matures on ${dateLabel(selected.maturityDate)}.` : unpaid.length ? 'The maturity date has been reached.' : 'This plan is ready to transfer.'}</p>}
                  {canRedeem && !confirmRedemption && <form onSubmit={reviewTransfer}><label>Transfer reference<input required maxLength={100} value={redemptionReference} placeholder="e.g. SCHEME-TRANSFER-001" disabled={Boolean(busy)} onChange={event => setRedemptionReference(event.target.value)} /></label><button className="primary-button scheme-submit" type="submit" disabled={Boolean(busy)}>Review advance transfer</button></form>}
                  {canRedeem && confirmRedemption && <div className="scheme-confirm" role="region" aria-labelledby="scheme-confirm-heading"><h4 id="scheme-confirm-heading">Confirm customer account credit</h4><p>Credit <strong>{money(selected.redemptionValue)}</strong> to <strong>{selected.customerName}</strong> for {selected.reference}.</p><p className="erp-muted">{money(selected.totalPaid)} collected savings + {money(selected.bonusAmount)} maturity bonus. Transfer reference: {redemptionReference.trim()}.</p><p className="erp-muted">This closes the plan, settles existing customer dues, and leaves any remainder as an advance. No cash payout is recorded.</p><div className="erp-actions"><button className="primary-button" type="button" disabled={Boolean(busy)} onClick={() => void redeemPlan()}>{busy === 'redeem' ? 'Transferring…' : `Confirm ${money(selected.redemptionValue)} credit`}</button><button className="ghost-button" type="button" disabled={Boolean(busy)} onClick={() => setConfirmRedemption(false)}>Cancel</button></div></div>}
                </>}
              </section>

              <section className="scheme-detail-section" aria-labelledby="scheme-receipts-heading">
                <h3 id="scheme-receipts-heading">Installment timeline</h3><p className="erp-muted scheme-help">Every installment with its due date and collection receipt.</p>
                <div className="erp-table-scroll"><table className="data-table scheme-timeline"><thead><tr><th scope="col">Installment / due</th><th scope="col">Collection</th><th scope="col">Receipt</th></tr></thead><tbody>
                  {Array.from({ length: selected.months }, (_, index) => {
                    const number = index + 1
                    const due = addMonths(selected.startDate, index)
                    const payment = selected.payments.find(receipt => receipt.installment === number)
                    return <tr key={number}><th scope="row">#{number}<small>{dateLabel(due)}</small></th><td>{payment ? <>{money(payment.amount)}<small>Paid {dateLabel(payment.paidAt)}</small></> : <><span className={due < today ? 'scheme-overdue' : 'erp-muted'}>{due < today ? 'Overdue' : due === today ? 'Due today' : 'Upcoming'}</span><small>{money(selected.monthlyAmount)}</small></>}</td><td>{payment?.reference ?? '—'}</td></tr>
                  })}
                </tbody></table></div>
              </section>
            </article>}
          </div>
        )}
      </section>
    </div>
  )
}
