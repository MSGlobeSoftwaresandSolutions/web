import { useEffect, useMemo, useState } from 'react'
import { dateLabel, downloadCsv, erpRequest, money } from './erp-api'
import type { StockAgeingReport, StockAgeingRow } from './erp-api'

const movementLabels: Record<StockAgeingRow['movement'], string> = { fast: 'Fast moving', slow: 'Slow moving', dead: 'Dead stock', new: 'New stock' }

export function StockAgeing() {
  const [report, setReport] = useState<StockAgeingReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [settings, setSettings] = useState({ deadStockDays: '90', lowStockThreshold: '3', salesWindowDays: '30' })
  const [applied, setApplied] = useState({ deadStockDays: 90, lowStockThreshold: 3, salesWindowDays: 30 })
  const [search, setSearch] = useState('')
  const [movement, setMovement] = useState('all')
  const [category, setCategory] = useState('all')
  const [branch, setBranch] = useState('all')
  const [lowStockOnly, setLowStockOnly] = useState(false)

  useEffect(() => {
    const onDataChanged = () => setReload(value => value + 1)
    window.addEventListener('tijori:data-changed', onDataChanged)
    return () => window.removeEventListener('tijori:data-changed', onDataChanged)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams(Object.entries(applied).map(([key, value]) => [key, String(value)]))
    erpRequest<StockAgeingReport>(`/api/reports/stock-ageing?${query}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setReport(value) })
      .catch((failure: unknown) => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load stock ageing.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [applied, reload])

  const rows = useMemo(() => (report?.products ?? []).filter(row =>
    `${row.name} ${row.sku}`.toLowerCase().includes(search.trim().toLowerCase()) &&
    (movement === 'all' || row.movement === movement) &&
    (category === 'all' || row.category === category) &&
    (branch === 'all' || row.branchName === branch) &&
    (!lowStockOnly || row.stock <= (report?.lowStockThreshold ?? 3)),
  ).sort((a, b) => b.ageDays - a.ageDays || a.name.localeCompare(b.name)), [report, search, movement, category, branch, lowStockOnly])
  const categories = [...new Set(report?.products.map(row => row.category) ?? [])].sort()
  const branches = [...new Set(report?.products.map(row => row.branchName) ?? [])].sort()
  const summary = report?.summary
  const refresh = () => { setLoading(true); setError(''); setReload(value => value + 1) }
  const exportRows = () => downloadCsv('stock-ageing', rows.map(row => ({
    SKU: row.sku, Item: row.name, Category: row.category, Branch: row.branchName,
    'Stock quantity': row.stock, 'Stock value': row.stockValue, 'Age days': row.ageDays,
    'Last received': row.lastReceivedAt, 'Last sold': row.lastSoldAt ?? 'Never sold',
    [`Sales in ${report?.salesWindowDays ?? 30} days`]: row.soldQuantity, Movement: movementLabels[row.movement],
  })))

  return <section className="page-shell erp-section">
    <div className="page-header"><div><p className="eyebrow">Inventory intelligence</p><h1>Stock ageing & movement</h1></div>
      <div className="erp-actions"><button className="ghost-button" type="button" disabled={loading} onClick={refresh}>Refresh</button>
        <button className="primary-button" type="button" disabled={!rows.length || loading || Boolean(error)} onClick={exportRows}>Export CSV</button></div>
    </div>
    {error && <div className="erp-error" role="alert">{error} <button className="ghost-button small-button" type="button" onClick={refresh}>Retry</button></div>}
    <div className="kpi-grid" aria-busy={loading}>
      <article className="stat-card gold"><span>Inventory value</span><strong>{loading || error ? '—' : money(summary?.stockValue ?? 0)}</strong><small>Items currently in stock</small></article>
      <article className="stat-card warning"><span>Dead stock value</span><strong>{loading || error ? '—' : money(summary?.deadStockValue ?? 0)}</strong><small>{summary?.deadStockItems ?? 0} product lines</small></article>
      <article className="stat-card"><span>Low stock</span><strong>{loading || error ? '—' : summary?.lowStockItems ?? 0}</strong><small>{report?.lowStockThreshold ?? applied.lowStockThreshold} or fewer pieces remaining</small></article>
      <article className="stat-card"><span>Fast moving</span><strong>{loading || error ? '—' : summary?.fastMovingItems ?? 0}</strong><small>Recent sales at least equal current stock</small></article>
    </div>
    <form className="panel erp-ageing-settings" onSubmit={event => {
      event.preventDefault()
      const deadStockDays = Number(settings.deadStockDays), lowStockThreshold = Number(settings.lowStockThreshold), salesWindowDays = Number(settings.salesWindowDays)
      if (![deadStockDays, lowStockThreshold, salesWindowDays].every(Number.isInteger) || deadStockDays < 1 || deadStockDays > 3650 || lowStockThreshold < 0 || lowStockThreshold > 10000 || salesWindowDays < 1 || salesWindowDays > 365) {
        setError('Enter whole numbers within the limits shown.')
        return
      }
      setLoading(true)
      setError('')
      setApplied({ deadStockDays, lowStockThreshold, salesWindowDays })
    }}>
      <div className="customer-field"><label htmlFor="dead-stock-days">Dead stock after (days)</label><input id="dead-stock-days" type="number" min="1" max="3650" step="1" required value={settings.deadStockDays} onChange={event => setSettings(value => ({ ...value, deadStockDays: event.target.value }))} /></div>
      <div className="customer-field"><label htmlFor="low-stock-count">Low stock threshold (pieces)</label><input id="low-stock-count" type="number" min="0" max="10000" step="1" required value={settings.lowStockThreshold} onChange={event => setSettings(value => ({ ...value, lowStockThreshold: event.target.value }))} /></div>
      <div className="customer-field"><label htmlFor="sales-window-days">Sales window (days)</label><input id="sales-window-days" type="number" min="1" max="365" step="1" required value={settings.salesWindowDays} onChange={event => setSettings(value => ({ ...value, salesWindowDays: event.target.value }))} /></div>
      <button className="primary-button" type="submit" disabled={loading}>Apply</button>
    </form>
    {!loading && !error && report && <>
      <div className="panel"><h3>Age of displayed stock</h3><div className="erp-ageing-buckets">{[
        { label: '0–30 days', min: 0, max: 30 }, { label: '31–60 days', min: 31, max: 60 },
        { label: '61–90 days', min: 61, max: 90 }, { label: 'Over 90 days', min: 91, max: Infinity },
      ].map(bucket => {
        const items = rows.filter(row => row.ageDays >= bucket.min && row.ageDays <= bucket.max)
        return <div key={bucket.label}><span>{bucket.label}</span><strong>{money(items.reduce((sum, row) => sum + row.stockValue, 0))}</strong><small>{items.reduce((sum, row) => sum + row.stock, 0)} pieces · {items.length} product lines</small></div>
      })}</div></div>
      <div className="panel">
        <div className="erp-toolbar">
          <input aria-label="Search stock by item or SKU" placeholder="Search item or SKU" value={search} onChange={event => setSearch(event.target.value)} />
          <select aria-label="Filter stock movement" value={movement} onChange={event => setMovement(event.target.value)}><option value="all">All movements</option>{Object.entries(movementLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
          <select aria-label="Filter stock category" value={category} onChange={event => setCategory(event.target.value)}><option value="all">All categories</option>{categories.map(value => <option key={value}>{value}</option>)}</select>
          <select aria-label="Filter stock branch" value={branch} onChange={event => setBranch(event.target.value)}><option value="all">All branches</option>{branches.map(value => <option key={value}>{value}</option>)}</select>
          <label className="erp-actions"><input type="checkbox" checked={lowStockOnly} onChange={event => setLowStockOnly(event.target.checked)} />Low stock only</label>
        </div>
        <p className="erp-muted">{rows.length} product lines · Updated {new Date(report.asOf).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</p>
        <div className="erp-table-scroll"><table className="data-table"><thead><tr><th>Item / SKU</th><th>Category / branch</th><th>Stock</th><th>Value</th><th>Age</th><th>Last sale</th><th>Sales ({report.salesWindowDays}d)</th><th>Movement</th></tr></thead><tbody>
          {rows.length === 0 ? <tr><td colSpan={8} className="empty-state">{report.products.length ? 'No stock matches these filters.' : 'No items in stock. Add inventory or record a purchase to begin.'}</td></tr> : rows.map(row => <tr key={row.id}>
            <td><strong>{row.name}</strong><small>{row.sku}</small></td><td>{row.category}<small>{row.branchName}</small></td><td>{row.stock}{row.stock <= report.lowStockThreshold && <small className="ledger-debit">Low stock</small>}</td>
            <td>{money(row.stockValue)}</td><td>{row.ageDays} days<small>Received {dateLabel(row.lastReceivedAt)}</small></td><td>{row.lastSoldAt ? dateLabel(row.lastSoldAt) : 'Never sold'}</td><td>{row.soldQuantity}</td><td><span className={`erp-status ${row.movement}`}>{movementLabels[row.movement]}</span></td>
          </tr>)}
        </tbody></table></div>
      </div>
      <p className="erp-muted">Age is measured from the latest stock receipt for each product, or its creation date when no receipt exists. Dead stock has no sales during the dead stock period and no recent receipt. Values use recorded cost prices, with selling prices used where costs are unavailable.</p>
    </>}
    {loading && <p className="empty-state" role="status">Loading stock ageing…</p>}
  </section>
}
