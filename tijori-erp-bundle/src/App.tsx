import { useEffect, useMemo, useRef, useState } from 'react'
import { calculateGoldBill, calculatePureGoldWeight } from '@tijori/shared'
import './App.css'
import './features/features.css'
import { OrdersRepairs, Karigars } from './features/Workshop'
import { SavingsSchemes } from './features/SavingsSchemes'
import { StockAgeing } from './features/StockAgeing'
import { WorkspaceModal, type AuthUserInfo, type WorkspaceInfo } from './features/WorkspaceModal'
import { DesktopSyncModal, type DesktopSyncStatus } from './features/DesktopSyncModal'

type AppProps = {
  webSession?: {
    user: AuthUserInfo
    workspace: WorkspaceInfo
  }
  onLogout?: () => void | Promise<void>
  onWorkspaceUpdated?: (workspace: WorkspaceInfo) => void
}

declare global {
  interface Window {
    tijoriApp?: {
      exit: () => void
      minimize: () => void
      savePdf?: (fileName: string, bytes: number[]) => Promise<{ canceled: boolean; filePath?: string }>
    }
  }
}

type Product = {
  id: string
  sku: string
  barcode: string
  name: string
  category: string
  metal: string
  purity: string
  imageUrl?: string | null
  grossWeight: number
  netWeight: number
  makingCharge: number
  sellPrice: number
  stock: number
}

type Branch = {
  id: string
  name: string
  code: string
}

type CartLine = {
  productId: string
  name: string
  sku: string
  quantity: number
  pureGoldWeight: number
  sourceGrossWeight: number
  sourceNetWeight: number
  purity: string
  goldRatePer10g: string
  labourRate: string
  otherTaxRate: string
  discount: string
  quickSell?: boolean
  quickSellDescription?: string
}

type InvoiceLine = CartLine & {
  unitPrice: number
  lineTotal: number
  labourCharges: number
  otherTax: number
}

type Invoice = {
  id: string
  customer: string
  paymentMode: string
  status: 'Paid' | 'Returned'
  total: number
  subtotal: number
  tax: number
  pureGoldWeight: number
  goldRatePer10g: number
  labourCharges: number
  otherTax: number
  items: InvoiceLine[]
  timestamp: string
}

type StockMovement = {
  id: string
  productId: string
  productName: string
  direction: 'in' | 'out'
  quantity: number
  reason: string
  reference: string
  createdAt: string
}

type PurchaseEntry = {
  id: string
  productId: string
  productName: string
  supplier: string
  invoiceNumber: string
  quantity: number
  unitWeight: number
  unitCost: number
  totalAmount: number
  category?: string
  metal?: string
  purity?: string
  grossWeight?: number
  netWeight?: number
  createdAt: string
}

type StockTransfer = {
  id: string
  productId: string
  productName: string
  fromBranch: string
  toBranch: string
  quantity: number
  reason: string
  createdAt: string
}

type Supplier = {
  id: string
  name: string
  company: string
  phone: string
  email: string
  lastOrderAt: string
  outstanding: number
}

type SupplierTransaction = {
  id: string
  supplierId: string
  supplierName: string
  type: 'opening' | 'bill' | 'payment'
  reference: string
  description: string
  baseWeight: number
  purity: string
  pureGoldWeight: number
  labourRate: number
  labourWeight: number
  otherTaxRate: number
  otherTaxWeight: number
  totalWeight: number
  createdAt: string
}

type Customer = {
  id: string
  name: string
  phone: string
  email: string
  creditBalance: number
  lastVisit: string
  tier: CustomerTier
}

type CustomerTier = 'Walk-in customer' | 'Relative' | 'Regular' | 'Retail' | 'VIP' | 'Dealer' | 'Wholesale'

const customerTiers: CustomerTier[] = [
  'Walk-in customer', 'Relative', 'Regular', 'Retail', 'VIP', 'Dealer', 'Wholesale',
]

const jewelleryCategories = [
  'Ring', 'Diamond ring', 'Earrings', 'UV earrings', 'Piped earrings', 'Diamond earrings',
  'Pendant', 'Necklace', 'Chain', 'Stud', 'Nose pin', 'Stud nose pin', 'Bangle', 'Bracelet',
  'Mangalsutra', 'Anklet', 'Other',
]

type CustomerTransaction = {
  id: string
  customerId: string
  customerName: string
  type: 'opening' | 'bill' | 'payment' | 'advance'
  reference: string
  description: string
  amount: number
  createdAt: string
}

type ProductForm = {
  sku: string
  barcode: string
  name: string
  category: string
  metal: string
  purity: string
  imageUrl: string | null
  grossWeight: string
  netMetalWeight: string
  makingCharge: string
  sellPrice: string
  stock: string
}

type ExportRecord = Record<string, string | number>
type ReportPeriod = 'week' | 'month' | 'twoMonths'
type ExportAction = 'print' | 'pdf' | 'spreadsheet' | 'share'
type ExportLayout = {
  orientation: 'portrait' | 'landscape'
  brandName: string
  footerText: string
  accentColor: string
  logoDataUrl: string
  headingSize: number
  fontSize: number
  rowSpacing: number
  sections: Array<'heading' | 'transactions'>
}

const reportPeriodLabels: Record<ReportPeriod, string> = {
  week: 'Last 7 days',
  month: 'Last 1 month',
  twoMonths: 'Last 2 months',
}

const exportPdf = async (
  title: string,
  records: ExportRecord[],
  action: 'print' | 'pdf' | 'share',
  layout: ExportLayout,
) => {
  const { jsPDF } = await import('jspdf')
  const document = new jsPDF({ unit: 'mm', format: 'a4', orientation: layout.orientation })
  const margin = 14
  const pageWidth = document.internal.pageSize.getWidth()
  const pageHeight = document.internal.pageSize.getHeight()
  const contentBottom = pageHeight - margin - 10
  const accentRgb = layout.accentColor.match(/[a-f\d]{2}/gi)?.map((part) => Number.parseInt(part, 16)) ?? [190, 132, 37]
  let y = 20
  const drawPageFrame = (page: number, totalPages: number) => {
    document.setDrawColor(224, 218, 205)
    document.setLineWidth(0.35)
    document.roundedRect(7, 7, pageWidth - 14, pageHeight - 14, 2, 2, 'S')
    document.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2])
    document.rect(7, 7, pageWidth - 14, 2, 'F')
    if (layout.footerText.trim()) {
      document.setDrawColor(224, 218, 205)
      document.line(margin, pageHeight - 15, pageWidth - margin, pageHeight - 15)
      document.setFont('helvetica', 'normal')
      document.setTextColor(92, 98, 105)
      document.setFontSize(Math.max(7, layout.fontSize - 2))
      document.text(document.splitTextToSize(layout.footerText.trim(), pageWidth - margin * 2 - 26) as string[], margin, pageHeight - 9)
    }
    document.setFont('helvetica', 'bold')
    document.setTextColor(accentRgb[0], accentRgb[1], accentRgb[2])
    document.setFontSize(8)
    document.text(`${page} / ${totalPages}`, pageWidth - margin, pageHeight - 9, { align: 'right' })
    document.setTextColor(0, 0, 0)
  }
  const addPage = () => {
    document.addPage()
    y = 20
  }

  for (const section of layout.sections) {
    if (section === 'heading') {
      const headerTop = y - 8
      document.setFillColor(29, 34, 43)
      document.roundedRect(margin, headerTop, pageWidth - margin * 2, 38, 2, 2, 'F')
      document.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2])
      document.rect(margin, headerTop, 2.2, 38, 'F')
      const textX = layout.logoDataUrl ? margin + 27 : margin + 8
      if (layout.logoDataUrl) {
        document.addImage(layout.logoDataUrl, layout.logoDataUrl.startsWith('data:image/png') ? 'PNG' : 'JPEG', margin + 7, headerTop + 7, 15, 15)
      }
      document.setTextColor(255, 255, 255)
      document.setFont('helvetica', 'bold')
      document.setFontSize(12)
      document.text(document.splitTextToSize(layout.brandName.trim() || 'Business Name', pageWidth - textX - margin - 48) as string[], textX, headerTop + 11)
      document.setFont('helvetica', 'normal')
      document.setTextColor(224, 226, 230)
      document.setFontSize(8)
      document.text('OFFICIAL SALES DOCUMENT', textX, headerTop + 17)
      document.setFont('helvetica', 'bold')
      document.setTextColor(255, 255, 255)
      document.setFontSize(layout.headingSize)
      const titleLines = document.splitTextToSize(title, pageWidth - margin * 2 - 16) as string[]
      document.text(titleLines, textX, headerTop + 26)
      document.setFont('helvetica', 'normal')
      document.setTextColor(218, 220, 224)
      document.setFontSize(7.5)
      document.text(`ISSUED ${new Date().toLocaleString()}`, pageWidth - margin - 7, headerTop + 34, { align: 'right' })
      document.setTextColor(0, 0, 0)
      y = headerTop + 46
    } else {
      for (const [index, record] of records.entries()) {
        const heading = String(record.Invoice ?? record.Reference ?? `Transaction ${index + 1}`)
        if (y + 12 > pageHeight - margin) {
          addPage()
        }
        document.setFillColor(29, 34, 43)
        document.roundedRect(margin, y - 4, pageWidth - margin * 2, 10, 1.5, 1.5, 'F')
        document.setFont('helvetica', 'bold')
        document.setTextColor(255, 255, 255)
        document.setFontSize(layout.fontSize + 1)
        document.text(heading, margin + 3, y + 1)
        y += 9

        document.setFont('helvetica', 'normal')
        document.setTextColor(0, 0, 0)
        document.setFontSize(layout.fontSize)
        for (const [key, value] of Object.entries(record)) {
          const labelWidth = Math.min(48, (pageWidth - margin * 2) * 0.32)
          const valueWidth = pageWidth - margin * 2 - labelWidth - 8
          const wrapped = document.splitTextToSize(String(value), valueWidth) as string[]
          const lineHeight = Math.max(4.2, layout.fontSize * 0.5)
          const rowHeight = Math.max(8, wrapped.length * lineHeight + 3)
          if (y + rowHeight > contentBottom) {
            addPage()
          }
          const isTotal = /^(grand total|total|amount due)$/i.test(key)
          if (isTotal) {
            document.setFillColor(250, 246, 236)
            document.roundedRect(margin, y - 3, pageWidth - margin * 2, rowHeight, 1, 1, 'F')
            document.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2])
            document.rect(margin, y - 3, 1.3, rowHeight, 'F')
          }
          document.setFont('helvetica', isTotal ? 'bold' : 'normal')
          if (isTotal) document.setTextColor(accentRgb[0], accentRgb[1], accentRgb[2])
          document.text(document.splitTextToSize(key, labelWidth) as string[], margin + 3, y + 1)
          document.setFont('helvetica', isTotal ? 'bold' : 'normal')
          document.text(wrapped, margin + labelWidth + 5, y + 1)
          document.setTextColor(0, 0, 0)
          y += rowHeight
        }
        y += layout.rowSpacing
      }
    }
  }

  const totalPages = document.getNumberOfPages()
  for (let page = 1; page <= totalPages; page += 1) {
    document.setPage(page)
    drawPageFrame(page, totalPages)
  }

  if (action === 'print') {
    document.autoPrint()
    const url = URL.createObjectURL(document.output('blob'))
    const printWindow = window.open(url, '_blank')
    if (!printWindow) {
      URL.revokeObjectURL(url)
      document.save(`${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`)
      window.alert('The print preview was blocked. The PDF was downloaded so you can open and print it.')
      return
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } else if (action === 'pdf') {
    document.save(`${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`)
  } else {
    const file = new File(
      [document.output('blob')],
      `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`,
      { type: 'application/pdf' },
    )
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ title, files: [file] })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }

    if (window.tijoriApp?.savePdf) {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()))
      const result = await window.tijoriApp.savePdf(file.name, bytes)
      if (!result.canceled && result.filePath) {
        window.alert(`PDF saved to ${result.filePath}. It is ready to attach in your sharing app.`)
      }
    } else {
      document.save(file.name)
      window.alert('PDF downloaded. It is ready to attach in your sharing app.')
    }
  }
}

const exportCsv = (title: string, records: ExportRecord[], headers: string[]) => {
  if (records.length === 0) return
  const escapeCell = (value: string | number) => {
    const text = String(value)
    const safeText = typeof value === 'string' && /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text
    return `"${safeText.replace(/"/g, '""')}"`
  }
  const content = [
    headers.map(escapeCell).join(','),
    ...records.map((record) => headers.map((header) => escapeCell(record[header] ?? '')).join(',')),
  ].join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function TransactionExportActions({
  title,
  records,
  autoOpen = false,
  onClose,
}: {
  title: string
  records: ExportRecord[]
  autoOpen?: boolean
  onClose?: () => void
}) {
  const [showEditor, setShowEditor] = useState(autoOpen)
  const [action, setAction] = useState<ExportAction>('print')
  const [draftTitle, setDraftTitle] = useState(title)
  const [draftRecords, setDraftRecords] = useState<ExportRecord[]>(() => records.map((record) =>
    Object.fromEntries(Object.entries(record).map(([key, value]) => [key, String(value)])),
  ))
  const [selectedRecordIndexes, setSelectedRecordIndexes] = useState<number[]>(() => records.map((_, index) => index))
  const [columnOrder, setColumnOrder] = useState<string[]>(() => [...new Set(records.flatMap((record) => Object.keys(record)))])
  const [hiddenColumns, setHiddenColumns] = useState<string[]>([])
  const [orientation, setOrientation] = useState<ExportLayout['orientation']>('portrait')
  const [brandName, setBrandName] = useState('Tijori Jewellery ERP')
  const [footerText, setFooterText] = useState('Thank you for your business.')
  const [accentColor, setAccentColor] = useState('#be8425')
  const [logoDataUrl, setLogoDataUrl] = useState('')
  const [headingSize, setHeadingSize] = useState(18)
  const [fontSize, setFontSize] = useState(10)
  const [rowSpacing, setRowSpacing] = useState(5)
  const [sections, setSections] = useState<ExportLayout['sections']>(['heading', 'transactions'])
  const [draggedColumn, setDraggedColumn] = useState<string | null>(null)

  const columns = [...new Set(draftRecords.flatMap((record) => Object.keys(record)))]
  const visibleColumns = columnOrder.filter((column) => columns.includes(column) && !hiddenColumns.includes(column))

  const openEditor = (nextAction: ExportAction) => {
    const nextRecords = records.map((record) =>
      Object.fromEntries(Object.entries(record).map(([key, value]) => [key, String(value)])),
    )
    setDraftTitle(title)
    setDraftRecords(nextRecords)
    setSelectedRecordIndexes(nextRecords.map((_, index) => index))
    setColumnOrder([...new Set(nextRecords.flatMap((record) => Object.keys(record)))])
    setHiddenColumns([])
    setAction(nextAction)
    setShowEditor(true)
  }

  const updateCell = (rowIndex: number, column: string, value: string) => {
    setDraftRecords((current) =>
      current.map((record, index) => index === rowIndex ? { ...record, [column]: value } : record),
    )
  }

  const moveColumn = (column: string, target: string) => {
    if (column === target) return
    setColumnOrder((current) => {
      const next = current.filter((item) => item !== column)
      next.splice(next.indexOf(target), 0, column)
      return next
    })
  }

  const moveSection = (section: ExportLayout['sections'][number], direction: -1 | 1) => {
    setSections((current) => {
      const index = current.indexOf(section)
      const nextIndex = index + direction
      if (nextIndex < 0 || nextIndex >= current.length) return current
      const next = [...current]
      ;[next[index], next[nextIndex]] = [next[nextIndex], next[index]]
      return next
    })
  }

  const runExport = async () => {
    try {
      const exportRecords = draftRecords.map((record) =>
        Object.fromEntries(visibleColumns.map((column) => [column, record[column] ?? ''])),
      )
      const selectedRecords = exportRecords.filter((_, index) => selectedRecordIndexes.includes(index))
      if (action === 'spreadsheet') {
        exportCsv(draftTitle, selectedRecords, visibleColumns)
      } else {
        await exportPdf(draftTitle, selectedRecords, action, {
          orientation,
          brandName,
          footerText,
          accentColor,
          logoDataUrl,
          headingSize,
          fontSize,
          rowSpacing,
          sections,
        })
      }
      setShowEditor(false)
      onClose?.()
    } catch (error) {
      window.alert(error instanceof Error ? error.message : `Unable to export ${title}`)
    }
  }

  return (
    <div className="transaction-export-actions" aria-label={`${title} export actions`}>
      <button type="button" className="ghost-button small-button" disabled={!records.length} onClick={() => openEditor('print')}>
        Print
      </button>
      <button type="button" className="ghost-button small-button" disabled={!records.length} onClick={() => openEditor('pdf')}>
        PDF
      </button>
      <button type="button" className="ghost-button small-button" disabled={!records.length} onClick={() => openEditor('spreadsheet')}>
        Spreadsheet
      </button>
      <button type="button" className="ghost-button small-button" disabled={!records.length} onClick={() => openEditor('share')}>
        Share PDF
      </button>
      {showEditor && (
        <div className="export-editor-backdrop">
          <section className="export-editor panel" role="dialog" aria-modal="true" aria-labelledby="export-editor-title">
            <div className="export-editor-header">
              <div>
                <p className="eyebrow">Customize before export</p>
                <h2 id="export-editor-title">Edit {action === 'spreadsheet' ? 'spreadsheet' : 'document'}</h2>
              </div>
              <button type="button" className="ghost-button" onClick={() => { setShowEditor(false); onClose?.() }}>Close</button>
            </div>
            <div className="export-editor-layout">
              <aside className="export-editor-settings">
                <label className="customer-field">
                  Document title
                  <input value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} />
                </label>
                {action !== 'spreadsheet' && (
                  <>
                    <label className="customer-field">
                      Business name
                      <input value={brandName} onChange={(event) => setBrandName(event.target.value)} />
                    </label>
                    <label className="customer-field">
                      Footer note
                      <input value={footerText} onChange={(event) => setFooterText(event.target.value)} />
                    </label>
                    <label className="customer-field">
                      Accent color
                      <input type="color" value={accentColor} onChange={(event) => setAccentColor(event.target.value)} />
                    </label>
                    <label className="customer-field">
                      Logo (PNG/JPEG, up to 1.5 MB)
                      <input
                        type="file"
                        accept="image/png,image/jpeg"
                        onChange={(event) => {
                          const file = event.target.files?.[0]
                          if (!file) return
                          if (file.size > 1_500_000) {
                            window.alert('Choose a PNG or JPEG logo smaller than 1.5 MB.')
                            event.target.value = ''
                            return
                          }
                          const reader = new FileReader()
                          reader.onload = () => {
                            if (typeof reader.result === 'string') setLogoDataUrl(reader.result)
                          }
                          reader.onerror = () => window.alert('Unable to read the selected logo file.')
                          reader.readAsDataURL(file)
                        }}
                      />
                      {logoDataUrl && (
                        <button type="button" className="ghost-button small-button" onClick={() => setLogoDataUrl('')}>
                          Remove logo
                        </button>
                      )}
                    </label>
                    <label className="customer-field">
                      Page orientation
                      <select value={orientation} onChange={(event) => setOrientation(event.target.value as ExportLayout['orientation'])}>
                        <option value="portrait">Portrait</option>
                        <option value="landscape">Landscape</option>
                      </select>
                    </label>
                    <label className="customer-field">
                      Heading size · {headingSize} pt
                      <input type="range" min={12} max={30} value={headingSize} onChange={(event) => setHeadingSize(Number(event.target.value))} />
                    </label>
                    <label className="customer-field">
                      Text size · {fontSize} pt
                      <input type="range" min={7} max={14} value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} />
                    </label>
                    <label className="customer-field">
                      Section spacing · {rowSpacing} mm
                      <input type="range" min={2} max={12} value={rowSpacing} onChange={(event) => setRowSpacing(Number(event.target.value))} />
                    </label>
                    <div className="export-layout-sections">
                      <strong>Move document sections</strong>
                      {sections.map((section, index) => (
                        <div key={section}>
                          <span>{section === 'heading' ? 'Title and generated date' : 'Transaction details'}</span>
                          <div>
                            <button type="button" className="ghost-button small-button" disabled={index === 0} onClick={() => moveSection(section, -1)}>↑</button>
                            <button type="button" className="ghost-button small-button" disabled={index === sections.length - 1} onClick={() => moveSection(section, 1)}>↓</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                <div className="export-column-settings">
                  <strong>{action === 'spreadsheet' ? 'Spreadsheet columns' : 'Visible fields (drag headings to reorder)'}</strong>
                  {columns.map((column) => (
                    <label key={column}>
                      <input
                        type="checkbox"
                        checked={!hiddenColumns.includes(column)}
                        onChange={() => setHiddenColumns((current) => current.includes(column)
                          ? current.filter((item) => item !== column)
                          : [...current, column])}
                      />
                      {column}
                    </label>
                  ))}
                </div>
              </aside>
              <div className="export-editor-preview">
                <div className="export-editor-table-wrap">
                  <table className="data-table export-editor-table">
                    <thead>
                      <tr>
                        <th>
                          <input
                            type="checkbox"
                            aria-label="Select all transactions"
                            checked={draftRecords.length > 0 && selectedRecordIndexes.length === draftRecords.length}
                            onChange={(event) => setSelectedRecordIndexes(
                              event.target.checked ? draftRecords.map((_, index) => index) : [],
                            )}
                          />
                        </th>
                        {visibleColumns.map((column) => (
                          <th
                            key={column}
                            draggable
                            onDragStart={() => setDraggedColumn(column)}
                            onDragOver={(event) => event.preventDefault()}
                            onDrop={() => {
                              if (draggedColumn) moveColumn(draggedColumn, column)
                              setDraggedColumn(null)
                            }}
                          >
                            {column} <span aria-hidden="true">↔</span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {draftRecords.map((record, rowIndex) => (
                        <tr key={rowIndex}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Include transaction ${rowIndex + 1}`}
                              checked={selectedRecordIndexes.includes(rowIndex)}
                              onChange={(event) => setSelectedRecordIndexes((current) => event.target.checked
                                ? [...current, rowIndex]
                                : current.filter((index) => index !== rowIndex))}
                            />
                          </td>
                          {visibleColumns.map((column) => (
                            <td key={column}>
                              <input
                                aria-label={`Row ${rowIndex + 1}, ${column}`}
                                value={record[column] ?? ''}
                                onChange={(event) => updateCell(rowIndex, column, event.target.value)}
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <div className="export-editor-footer">
              <span>{selectedRecordIndexes.length} of {draftRecords.length} transaction{draftRecords.length === 1 ? '' : 's'} selected · {visibleColumns.length} field{visibleColumns.length === 1 ? '' : 's'} included</span>
              <div>
                <button type="button" className="ghost-button" onClick={() => { setShowEditor(false); onClose?.() }}>Cancel</button>
                <button type="button" className="primary-button" disabled={!draftTitle.trim() || !visibleColumns.length || !selectedRecordIndexes.length} onClick={() => void runExport()}>
                  {action === 'print' ? 'Print' : action === 'spreadsheet' ? 'Download spreadsheet' : action === 'share' ? 'Share PDF' : 'Download PDF'}
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

const createEmptyProductForm = (): ProductForm => ({
  sku: '',
  barcode: '',
  name: '',
  category: 'Ring',
  metal: 'Gold',
  purity: '916',
  imageUrl: null,
  grossWeight: '',
  netMetalWeight: '',
  makingCharge: '0',
  sellPrice: '0',
  stock: '0',
})

const modules = [
  'Dashboard',
  'Inventory',
  'Quick Bill',
  'Purchases',
  'Sales',
  'Suppliers',
  'Customers',
  'Orders & Repairs',
  'Karigars',
  'Savings Schemes',
  'Stock Ageing',
  'Reports',
] as const

type ModuleName = (typeof modules)[number]

const formatCurrency = (value: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(value)

const formatGoldWeight = (value: number) => `${Number(value).toFixed(3)} g`
const formatSupplierBalance = (value: number) =>
  value < -0.0005 ? `Advance ${formatGoldWeight(Math.abs(value))}` : `Owed ${formatGoldWeight(Math.max(0, value))}`

type RateNotification = { id: string; message: string; timestamp: string; direction: 'up' | 'down'; category: 'gold' | 'stock'; read: boolean }
const parseBillInput = (value: string) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const productImageLimit = 1_500_000

function ProductArtwork({ category, name }: { category: string; name: string }) {
  const kind = category.toLowerCase()
  const isNosePin = kind.includes('nose')
  const isPendant = kind.includes('pendant')
  const isDiamond = kind.includes('diamond')
  const isRing = kind.includes('ring') || name.toLowerCase().includes('ring')

  return (
    <svg
      className="catalogue-artwork"
      viewBox="0 0 120 120"
      role="img"
      aria-label={`Illustration of ${name}`}
    >
      <rect width="120" height="120" rx="14" fill="#171b22" />
      <circle cx="60" cy="56" r="39" fill="#20242a" />
      {isNosePin ? (
        <>
          <path d="M60 31c15 4 23 17 20 32-2 12-10 20-20 29-10-9-18-17-20-29-3-15 5-28 20-32z" fill="none" stroke="#d6a64c" strokeWidth="6" />
          <circle cx="60" cy="70" r="9" fill={isDiamond ? '#e9f5ff' : '#bd8736'} stroke="#fff0c3" strokeWidth="3" />
        </>
      ) : isRing ? (
        <>
          <ellipse cx="60" cy="71" rx="27" ry="17" fill="none" stroke="#d6a64c" strokeWidth="10" />
          <ellipse cx="60" cy="71" rx="16" ry="9" fill="#20242a" stroke="#f1d28a" strokeWidth="2" />
          <path d="M45 48 52 34h16l7 14-15 11z" fill={isDiamond ? '#e9f5ff' : '#b9822f'} stroke="#f1d28a" strokeWidth="2" />
          <path d="m52 34 8 25 8-25" fill="none" stroke="#f8dda0" strokeWidth="1.5" />
        </>
      ) : kind.includes('earring') || kind.includes('stud') ? (
        <>
          <path d="M43 35v23m34-23v23" stroke="#e2bb69" strokeWidth="4" strokeLinecap="round" />
          <circle cx="43" cy="69" r="12" fill={isDiamond ? '#e9f5ff' : '#bd8736'} stroke="#f5d88e" strokeWidth="3" />
          <circle cx="77" cy="69" r="12" fill={isDiamond ? '#e9f5ff' : '#bd8736'} stroke="#f5d88e" strokeWidth="3" />
          <path d="m38 92 5-8 5 8-5 7zm29 0 5-8 5 8-5 7z" fill="#f1d28a" />
        </>
      ) : kind.includes('bangle') || kind.includes('bracelet') ? (
        <>
          <ellipse cx="60" cy="62" rx="24" ry="34" fill="none" stroke="#d19a3e" strokeWidth="8" />
          <ellipse cx="60" cy="62" rx="16" ry="27" fill="none" stroke="#f1d28a" strokeWidth="3" />
          <path d="M40 42 48 37m24 0 8 5M37 62h7m32 0h7M42 82l7 5m22 0 7-5" stroke="#ffe8ab" strokeWidth="2" />
        </>
      ) : kind.includes('necklace') || kind.includes('chain') || isPendant || kind.includes('mangalsutra') ? (
        <>
          <path d="M34 34c3 26 11 43 26 53 15-10 23-27 26-53" fill="none" stroke="#d6a64c" strokeWidth="5" />
          <path d="m60 78 12 12-12 17-12-17z" fill="#bc8736" stroke="#f5d88e" strokeWidth="2" />
          <circle cx="60" cy="91" r="4" fill="#fff1bd" />
        </>
      ) : (
        <>
          <path d="m60 29 24 19-8 33-16 15-16-15-8-33z" fill="#bd8736" stroke="#f5d88e" strokeWidth="3" />
          <path d="m36 48 24 9 24-9M44 81l16-24 16 24M60 29v66" fill="none" stroke="#f6dfa7" strokeWidth="2" />
        </>
      )}
      <path d="M19 105h82" stroke="#bd8736" strokeOpacity=".55" strokeWidth="2" />
    </svg>
  )
}

function ProductImage({
  product,
  className = '',
}: {
  product: Pick<Product, 'imageUrl' | 'category' | 'name'>
  className?: string
}) {
  return (
    <div className={`product-image ${className}`}>
      {product.imageUrl ? (
        <img src={product.imageUrl} alt={product.name} loading="lazy" />
      ) : (
        <ProductArtwork category={product.category} name={product.name} />
      )}
    </div>
  )
}

const tryGetPureGoldWeight = (product: Product): number | null => {
  try {
    return calculatePureGoldWeight(product.netWeight, product.purity)
  } catch {
    return null
  }
}

const getPureGoldWeight = (product: Product) => tryGetPureGoldWeight(product) ?? 0

const formatPurityLabel = (purity: string) => {
  const value = Number(purity)
  if (Number.isFinite(value) && value > 24 && value <= 1000) {
    return `${purity} (${Math.round(value * 24 / 1000)}K)`
  }
  if (/^\d+(?:\.\d+)?$/i.test(purity) && value > 0 && value <= 24) return `${purity}K`
  return purity
}

function App({ webSession, onLogout, onWorkspaceUpdated }: AppProps = {}) {
  const notificationsStorageKey = webSession
    ? `tijori-rate-notifications:${webSession.workspace.id}`
    : 'tijori-rate-notifications'
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false)
  const [desktopSyncModalOpen, setDesktopSyncModalOpen] = useState(false)
  const [desktopSyncStatus, setDesktopSyncStatus] = useState<DesktopSyncStatus>({
    connected: false,
    state: 'disconnected',
    serverUrl: null,
    email: null,
    userName: null,
    workspaceId: null,
    workspaceName: null,
    autoSync: true,
    lastSyncedAt: null,
    lastError: null,
    lastStats: null,
  })
  const [syncRevision, setSyncRevision] = useState(0)
  const [liveConnected, setLiveConnected] = useState(false)
  const [showStartupSplash, setShowStartupSplash] = useState(!webSession)
  const [showReportDialog, setShowReportDialog] = useState(false)
  const [reportExportRecords, setReportExportRecords] = useState<ExportRecord[] | null>(null)
  const [reportPeriod, setReportPeriod] = useState<ReportPeriod>('month')
  const [activeModule, setActiveModule] = useState<ModuleName>('Dashboard')
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [rateNotifications, setRateNotifications] = useState<RateNotification[]>(() => {
    try { const saved = JSON.parse(localStorage.getItem(notificationsStorageKey) || '[]'); return Array.isArray(saved) ? saved : [] } catch { return [] }
  })
  const previousLowStockIdsRef = useRef(new Set<string>())
  const [products, setProducts] = useState<Product[]>([])
  const [productFormOpen, setProductFormOpen] = useState(false)
  const [editingProductId, setEditingProductId] = useState<string | null>(null)
  const [productForm, setProductForm] = useState<ProductForm>(createEmptyProductForm)
  const [cart, setCart] = useState<CartLine[]>([])
  const [quickSellName, setQuickSellName] = useState('')
  const [quickSellDescription, setQuickSellDescription] = useState('')
  const [quickSellGrossWeight, setQuickSellGrossWeight] = useState('')
  const [quickSellNetWeight, setQuickSellNetWeight] = useState('')
  const [quickSellPurity, setQuickSellPurity] = useState('916')
  const [quickSellQuantity, setQuickSellQuantity] = useState('1')
  const [customerName, setCustomerName] = useState('Walk-in customer')
  const [paymentMode, setPaymentMode] = useState('UPI')
  const [searchTerm, setSearchTerm] = useState('')
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [stockMovements, setStockMovements] = useState<StockMovement[]>([])
  const [purchases, setPurchases] = useState<PurchaseEntry[]>([])
  const [purchaseProductName, setPurchaseProductName] = useState('')
  const [purchaseCategory, setPurchaseCategory] = useState('Other')
  const [purchaseMetal, setPurchaseMetal] = useState('Gold')
  const [purchasePurity, setPurchasePurity] = useState('22K')
  const [purchaseGrossWeight, setPurchaseGrossWeight] = useState(0)
  const [purchaseNetWeight, setPurchaseNetWeight] = useState(0)
  const [purchaseSeller, setPurchaseSeller] = useState('')
  const [purchaseInvoiceNumber, setPurchaseInvoiceNumber] = useState('')
  const [purchaseQuantity, setPurchaseQuantity] = useState(1)
  const [purchaseSellerAmount, setPurchaseSellerAmount] = useState(0)
  const [customerLabourRate, setCustomerLabourRate] = useState('8')
  const [customerOtherTaxRate, setCustomerOtherTaxRate] = useState('0')
  const [goldRatePer10g, setGoldRatePer10g] = useState('')
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [supplierTransactions, setSupplierTransactions] = useState<SupplierTransaction[]>([])
  const [supplierTab, setSupplierTab] = useState<'directory' | 'billing'>('directory')
  const [selectedSupplierId, setSelectedSupplierId] = useState('')
  const [supplierTransactionType, setSupplierTransactionType] = useState<'bill' | 'payment'>('bill')
  const [supplierTransactionReference, setSupplierTransactionReference] = useState('')
  const [supplierTransactionDescription, setSupplierTransactionDescription] = useState('')
  const [supplierTransactionWeight, setSupplierTransactionWeight] = useState(0)
  const [supplierTransactionPurity, setSupplierTransactionPurity] = useState('22K')
  const [supplierTransactionLabourRate, setSupplierTransactionLabourRate] = useState(0)
  const [supplierTransactionOtherTaxRate, setSupplierTransactionOtherTaxRate] = useState(0)
  const [customers, setCustomers] = useState<Customer[]>([])
  const [customerTransactions, setCustomerTransactions] = useState<CustomerTransaction[]>([])
  const [customerTab, setCustomerTab] = useState<'directory' | 'billing'>('directory')
  const [selectedCustomerId, setSelectedCustomerId] = useState('')
  const [customerTransactionType, setCustomerTransactionType] = useState<'bill' | 'payment' | 'advance'>('bill')
  const [customerTransactionReference, setCustomerTransactionReference] = useState('')
  const [customerTransactionDescription, setCustomerTransactionDescription] = useState('')
  const [today] = useState(() => new Date().toDateString())
  const [customerTransactionAmount, setCustomerTransactionAmount] = useState(0)
  const [stockTransfers, setStockTransfers] = useState<StockTransfer[]>([])
  const [transferProductId, setTransferProductId] = useState('')
  const [branches, setBranches] = useState<Branch[]>([])
  const [selectedBranchId, setSelectedBranchId] = useState('')
  const [branchManagerOpen, setBranchManagerOpen] = useState(false)
  const [editingBranchId, setEditingBranchId] = useState<string | null>(null)
  const [branchForm, setBranchForm] = useState({ name: '', code: '' })
  const [transferFromBranchId, setTransferFromBranchId] = useState('')
  const [transferToBranchId, setTransferToBranchId] = useState('')
  const [transferQuantity, setTransferQuantity] = useState(1)
  const [transferReason, setTransferReason] = useState('Branch restock')
  const [supplierForm, setSupplierForm] = useState({
    name: '',
    company: '',
    phone: '',
    email: '',
  })
  const [customerForm, setCustomerForm] = useState({
    name: '',
    phone: '',
    email: '',
    tier: 'Retail' as Customer['tier'],
    advanceAmount: '',
  })
  const [editingSupplierId, setEditingSupplierId] = useState<string | null>(null)
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null)


  useEffect(() => { localStorage.setItem(notificationsStorageKey, JSON.stringify(rateNotifications)) }, [notificationsStorageKey, rateNotifications])

  useEffect(() => {
    const lowStockProducts = products.filter((product) => product.stock > 0 && product.stock <= 3)
    const previousLowStockIds = previousLowStockIdsRef.current
    const newlyLowStock = lowStockProducts.filter((product) => !previousLowStockIds.has(product.id))
    previousLowStockIdsRef.current = new Set(lowStockProducts.map((product) => product.id))
    if (!newlyLowStock.length) return

    const timestamp = new Date().toISOString()
    const alerts = newlyLowStock.map((product, index): RateNotification => ({
      id: `stock-${product.id}-${Date.now()}-${index}`,
      category: 'stock',
      direction: 'down',
      read: false,
      timestamp,
      message: `${product.name} is low on stock (${product.stock} ${product.stock === 1 ? 'item' : 'items'} remaining).`,
    }))
    setRateNotifications((items) => [...alerts, ...items].slice(0, 50))
  }, [products])

  useEffect(() => {
    const splashTimeout = window.setTimeout(() => setShowStartupSplash(false), 2800)
    return () => window.clearTimeout(splashTimeout)
  }, [])

  // Subscribe to real-time SSE change events (web multi-user & desktop cloud sync).
  useEffect(() => {
    let refreshTimer: number | undefined
    const events = new EventSource('/api/sync/events')
    const triggerRefresh = () => {
      if (refreshTimer) window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => {
        setSyncRevision((prev) => prev + 1)
        window.dispatchEvent(new CustomEvent('tijori:data-changed'))
      }, 150)
    }

    events.addEventListener('connected', () => setLiveConnected(true))
    events.addEventListener('data-changed', triggerRefresh)
    events.onerror = () => setLiveConnected(false)

    return () => {
      if (refreshTimer) window.clearTimeout(refreshTimer)
      events.close()
    }
  }, [])

  // In desktop mode, track Cloud Sync status so the sidebar card reflects live connection state.
  useEffect(() => {
    if (webSession) return
    let active = true
    const loadStatus = () => {
      fetch('/api/desktop-sync/status')
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (active && data && typeof data.connected === 'boolean') {
            setDesktopSyncStatus(data as DesktopSyncStatus)
          }
        })
        .catch(() => {})
    }
    loadStatus()
    const onDataChanged = () => loadStatus()
    window.addEventListener('tijori:data-changed', onDataChanged)
    return () => {
      active = false
      window.removeEventListener('tijori:data-changed', onDataChanged)
    }
  }, [webSession])

  useEffect(() => {
    const loadProducts = async () => {
      try {
        const response = await fetch('/api/products')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { products?: Array<Record<string, unknown>> }
        const remoteProducts = payload.products ?? []

        setProducts(
          remoteProducts.map((product) => ({
            id: String(product.id ?? ''),
            sku: String(product.sku ?? ''),
            barcode: String(product.barcode ?? ''),
            name: String(product.name ?? ''),
            category: String(product.category ?? ''),
            metal: String(product.metal ?? ''),
            purity: String(product.purity ?? ''),
            imageUrl: typeof product.imageUrl === 'string' ? product.imageUrl : null,
            grossWeight: Number(product.grossWeight ?? 0),
            netWeight: Number(product.netMetalWeight ?? 0),
            makingCharge: Number(product.makingCharges ?? 0),
            sellPrice: Number(product.sellPrice ?? 0),
            stock: Number(product.stock ?? 0),
          })),
        )
      } catch {
        setProducts([])
      }
    }

    const loadBranches = async () => {
      try {
        const response = await fetch('/api/branches')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { branches?: Branch[] }
        const remoteBranches = payload.branches ?? []
        setBranches(remoteBranches)
        setSelectedBranchId((current) =>
          remoteBranches.some((branch) => branch.id === current)
            ? current
            : remoteBranches[0]?.id ?? '',
        )
      } catch {
        setBranches([])
        setSelectedBranchId('')
      }
    }

    const loadStockMovements = async () => {
      try {
        const response = await fetch('/api/stock-movements')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { movements?: StockMovement[] }
        setStockMovements(payload.movements ?? [])
      } catch {
        setStockMovements([])
      }
    }

    const loadPurchases = async () => {
      try {
        const response = await fetch('/api/purchases')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { purchases?: PurchaseEntry[] }
        setPurchases(payload.purchases ?? [])
      } catch {
        setPurchases([])
      }
    }

    const loadSuppliers = async () => {
      try {
        const response = await fetch('/api/suppliers')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { suppliers?: Supplier[] }
        setSuppliers(payload.suppliers ?? [])
      } catch {
        setSuppliers([])
      }
    }

    const loadSupplierTransactions = async () => {
      try {
        const response = await fetch('/api/supplier-transactions')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { transactions?: SupplierTransaction[] }
        setSupplierTransactions(payload.transactions ?? [])
      } catch {
        setSupplierTransactions([])
      }
    }

    const loadCustomers = async () => {
      try {
        const response = await fetch('/api/customers')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { customers?: Customer[] }
        setCustomers(payload.customers ?? [])
      } catch {
        setCustomers([])
      }
    }

    const loadCustomerTransactions = async () => {
      try {
        const response = await fetch('/api/customer-transactions')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { transactions?: CustomerTransaction[] }
        setCustomerTransactions(payload.transactions ?? [])
      } catch {
        setCustomerTransactions([])
      }
    }

    const loadTransfers = async () => {
      try {
        const response = await fetch('/api/stock-transfers')
        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`)
        }

        const payload = (await response.json()) as { transfers?: StockTransfer[] }
        setStockTransfers(payload.transfers ?? [])
      } catch {
        setStockTransfers([])
      }
    }

    void loadProducts()
    void loadBranches()
    void loadStockMovements()
    void loadPurchases()
    void loadSuppliers()
    void loadSupplierTransactions()
    void loadCustomers()
    void loadCustomerTransactions()
    void loadTransfers()
  }, [syncRevision])

  const visibleProducts = useMemo(
    () =>
      products.filter((product) => {
        if (product.stock <= 0) return false

        const term = searchTerm.trim().toLowerCase()
        if (!term) return true

        return (
          product.name.toLowerCase().includes(term) ||
          product.sku.toLowerCase().includes(term) ||
          product.barcode.toLowerCase().includes(term)
        )
      }),
    [products, searchTerm],
  )

  const getCartLineBill = (item: CartLine) => {
    const itemWeight = item.pureGoldWeight * item.quantity
    const itemRate = parseBillInput(item.goldRatePer10g)
    const discount = Math.min(
      Math.max(0, parseBillInput(item.discount)),
      (itemWeight / 10) * itemRate,
    )
    const discountedWeight = itemRate > 0 ? itemWeight - (discount / itemRate) * 10 : itemWeight
    return calculateGoldBill({
      pureGoldWeight: discountedWeight,
      goldRatePer10g: itemRate,
      labourRate: parseBillInput(item.labourRate) / 100,
      otherTaxRate: parseBillInput(item.otherTaxRate) / 100,
    })
  }
  const cartLineBills = cart.map((item) => ({ item, itemBill: getCartLineBill(item) }))
  const subtotalWeight = cart.reduce((sum, item) => sum + item.pureGoldWeight * item.quantity, 0)
  const bill = cartLineBills.reduce(
    (totals, { itemBill }) => ({
      subtotal: totals.subtotal + itemBill.subtotal,
      labourWeight: totals.labourWeight + itemBill.labourWeight,
      otherTaxWeight: totals.otherTaxWeight + itemBill.otherTaxWeight,
      billableWeight: totals.billableWeight + itemBill.billableWeight,
      labourCharges: totals.labourCharges + itemBill.labourCharges,
      otherTax: totals.otherTax + itemBill.otherTax,
      total: totals.total + itemBill.total,
    }),
    {
      subtotal: 0,
      labourWeight: 0,
      otherTaxWeight: 0,
      billableWeight: 0,
      labourCharges: 0,
      otherTax: 0,
      total: 0,
    },
  )

  const inventoryGrossWeight = products.reduce(
    (sum, product) => sum + product.grossWeight * product.stock,
    0,
  )
  const inventoryGoldWeight = products.reduce(
    (sum, product) => sum + getPureGoldWeight(product) * product.stock,
    0,
  )
  const lowStockItems = products.filter((product) => product.stock > 0 && product.stock <= 3).length
  const totalSales = invoices.reduce((sum, invoice) => sum + invoice.total, 0)
  const todaysGrossMargin = invoices
    .filter((invoice) => invoice.status === 'Paid' && new Date(invoice.timestamp).toDateString() === today)
    .reduce((sum, invoice) => sum + (Number(invoice.otherTax) || 0), 0)
  const supplierOutstanding = suppliers.reduce((sum, supplier) => sum + Math.max(0, supplier.outstanding), 0)
  const supplierAdvances = suppliers.reduce((sum, supplier) => sum + Math.max(0, -supplier.outstanding), 0)
  const selectedSupplier = suppliers.find((supplier) => supplier.id === selectedSupplierId)
  const supplierBaseWeight = Number(supplierTransactionWeight) || 0
  const supplierPureGoldWeight =
    supplierTransactionType === 'bill'
      ? Number(calculatePureGoldWeight(supplierBaseWeight, supplierTransactionPurity).toFixed(3))
      : supplierBaseWeight
  const supplierLabourWeight =
    supplierTransactionType === 'bill'
      ? (supplierPureGoldWeight * supplierTransactionLabourRate) / 100
      : 0
  const supplierOtherTaxWeight =
    supplierTransactionType === 'bill'
      ? (supplierPureGoldWeight * supplierTransactionOtherTaxRate) / 100
      : 0
  const supplierBillableWeight = supplierPureGoldWeight + supplierLabourWeight + supplierOtherTaxWeight
  const supplierProjectedBalance = Number((
    (selectedSupplier?.outstanding ?? 0) -
    (supplierTransactionType === 'payment' ? supplierBaseWeight : supplierBillableWeight)
  ).toFixed(3))
  const selectedSupplierTransactions = supplierTransactions.filter(
    (transaction) => transaction.supplierId === selectedSupplierId,
  )
  const supplierLedgerRows = selectedSupplierTransactions.reduce<{
    rows: Array<SupplierTransaction & { balanceAfter: number }>
    cursor: number
  }>((acc, transaction) => {
    const balanceAfter = Number(acc.cursor.toFixed(3))
    const effect = transaction.type === 'payment' ? -transaction.totalWeight : transaction.totalWeight
    return {
      rows: acc.rows.concat({ ...transaction, balanceAfter }),
      cursor: Number((acc.cursor - effect).toFixed(3)),
    }
  }, { rows: [], cursor: selectedSupplier?.outstanding ?? 0 }).rows
  const customerReceivables = customers.reduce((sum, customer) => sum + Math.max(0, customer.creditBalance), 0)
  const customerAdvances = customers.reduce((sum, customer) => sum + Math.max(0, -customer.creditBalance), 0)
  const selectedCustomer = customers.find((customer) => customer.id === selectedCustomerId)
  const selectedCustomerTransactions = customerTransactions.filter(
    (transaction) => transaction.customerId === selectedCustomerId,
  )
  const customerLedgerRows = selectedCustomerTransactions.reduce<{
    rows: Array<CustomerTransaction & { balanceAfter: number }>
    cursor: number
  }>((acc, transaction) => {
    const balanceAfter = Number(acc.cursor.toFixed(2))
    const effect = transaction.type === 'bill' ? transaction.amount : -transaction.amount
    return {
      rows: acc.rows.concat({ ...transaction, balanceAfter }),
      cursor: Number((acc.cursor - effect).toFixed(2)),
    }
  }, { rows: [], cursor: selectedCustomer?.creditBalance ?? 0 }).rows
  const currentTransferProductId = products.some((product) => product.id === transferProductId)
    ? transferProductId
    : products[0]?.id ?? ''
  const currentTransferFromBranchId = branches.some((branch) => branch.id === transferFromBranchId)
    ? transferFromBranchId
    : selectedBranchId
  const currentTransferToBranchId = branches.some(
    (branch) => branch.id === transferToBranchId && branch.id !== currentTransferFromBranchId,
  )
    ? transferToBranchId
    : branches.find((branch) => branch.id !== currentTransferFromBranchId)?.id ?? ''
  const totalPurchaseValue = purchases.reduce((sum, purchase) => sum + purchase.totalAmount, 0)

  const printTransactionReport = async () => {
    const now = new Date()
    const startDate = new Date(now)
    if (reportPeriod === 'week') startDate.setDate(startDate.getDate() - 6)
    if (reportPeriod === 'month') startDate.setMonth(startDate.getMonth() - 1)
    if (reportPeriod === 'twoMonths') startDate.setMonth(startDate.getMonth() - 2)
    startDate.setHours(0, 0, 0, 0)
    try {
      const query = new URLSearchParams({ from: startDate.toISOString(), to: now.toISOString() })
      const response = await fetch(`/api/reports/transactions?${query.toString()}`)
      if (!response.ok) {
        const errorPayload = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(errorPayload.message ?? 'Unable to load transactions for this report')
      }

      const payload = (await response.json()) as { records?: ExportRecord[] }
      const records = (payload.records ?? []).map((record) => ({
        ...record,
        Date: new Date(String(record.Date)).toLocaleString(),
      }))
      if (records.length === 0) {
        window.alert(`No transactions were found for ${reportPeriodLabels[reportPeriod].toLowerCase()}.`)
        return
      }

      setReportExportRecords(records)
      setShowReportDialog(false)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to print the transaction report')
    }
  }

  const openNewProductForm = () => {
    setEditingProductId(null)
    setProductForm(createEmptyProductForm())
    setProductFormOpen(true)
  }

  const openEditProductForm = (product: Product) => {
    setEditingProductId(product.id)
    setProductForm({
      sku: product.sku,
      barcode: product.barcode,
      name: product.name,
      category: product.category,
      metal: product.metal,
      purity: product.purity,
      imageUrl: product.imageUrl ?? null,
      grossWeight: String(product.grossWeight),
      netMetalWeight: String(product.netWeight),
      makingCharge: String(product.makingCharge),
      sellPrice: String(product.sellPrice),
      stock: String(product.stock),
    })
    setProductFormOpen(true)
  }

  const selectProductImage = (file?: File) => {
    if (!file) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      window.alert('Choose a JPEG, PNG, or WebP image.')
      return
    }
    if (file.size > productImageLimit) {
      window.alert('Product images must be 1.5 MB or smaller.')
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      const imageUrl = reader.result
      if (typeof imageUrl !== 'string') {
        window.alert('Unable to read the selected product image.')
        return
      }
      setProductForm((current) => ({ ...current, imageUrl }))
    }
    reader.onerror = () => window.alert('Unable to read the selected product image.')
    reader.readAsDataURL(file)
  }

  const saveProduct = async () => {
    const payload = {
      ...productForm,
      sku: productForm.sku.trim(),
      barcode: productForm.barcode.trim(),
      name: productForm.name.trim(),
      category: productForm.category.trim(),
      metal: productForm.metal.trim(),
      purity: productForm.purity.trim(),
      grossWeight: Number(productForm.grossWeight),
      netMetalWeight: Number(productForm.netMetalWeight),
      makingCharge: Number(productForm.makingCharge),
      sellPrice: Number(productForm.sellPrice),
      stock: Number(productForm.stock),
    }

    if (!payload.name || !payload.sku || !payload.category || !payload.purity) {
      window.alert('Enter a product name, SKU, category, and purity.')
      return
    }
    if (
      !Number.isFinite(payload.grossWeight) ||
      !Number.isFinite(payload.netMetalWeight) ||
      !Number.isFinite(payload.stock) ||
      payload.grossWeight < 0 ||
      payload.netMetalWeight < 0 ||
      payload.stock < 0 ||
      !Number.isInteger(payload.stock)
    ) {
      window.alert('Enter valid non-negative weights and a whole-number stock quantity.')
      return
    }

    try {
      const response = await fetch(
        editingProductId ? `/api/products/${editingProductId}` : '/api/products',
        {
          method: editingProductId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      )
      const result = (await response.json()) as { product?: Record<string, unknown>; message?: string }
      if (!response.ok) {
        throw new Error(result.message ?? 'Unable to save product')
      }
      if (!result.product) {
        throw new Error('Product was not returned by the API')
      }

      const savedProduct: Product = {
        id: String(result.product.id ?? ''),
        sku: String(result.product.sku ?? ''),
        barcode: String(result.product.barcode ?? ''),
        name: String(result.product.name ?? ''),
        category: String(result.product.category ?? ''),
        metal: String(result.product.metal ?? 'Gold'),
        purity: String(result.product.purity ?? '916'),
        imageUrl: typeof result.product.imageUrl === 'string' ? result.product.imageUrl : null,
        grossWeight: Number(result.product.grossWeight ?? 0),
        netWeight: Number(result.product.netMetalWeight ?? 0),
        makingCharge: Number(result.product.makingCharges ?? 0),
        sellPrice: Number(result.product.sellPrice ?? 0),
        stock: Number(result.product.stock ?? 0),
      }
      setProducts((current) =>
        editingProductId
          ? current.map((product) => (product.id === savedProduct.id ? savedProduct : product))
          : [...current, savedProduct].sort((left, right) => left.name.localeCompare(right.name)),
      )
      setProductFormOpen(false)
      setEditingProductId(null)
      setProductForm(createEmptyProductForm())
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to save product')
    }
  }

  const addToCart = (product: Product) => {
    if (product.stock <= 0) {
      window.alert(`${product.name} is out of stock and cannot be added to this bill.`)
      return
    }

    const pureGoldWeight = tryGetPureGoldWeight(product)
    if (pureGoldWeight === null) {
      window.alert(`${product.name} has invalid net weight or purity. Correct its inventory details before billing.`)
      return
    }

    const existing = cart.find((item) => item.productId === product.id)
    if (existing && existing.quantity >= product.stock) {
      window.alert(`Only ${product.stock} ${product.stock === 1 ? 'piece is' : 'pieces are'} available for ${product.name}.`)
      return
    }

    setCart((currentCart) => {
      const existing = currentCart.find((item) => item.productId === product.id)

      if (existing) {
        return currentCart.map((item) =>
          item.productId === product.id
            ? { ...item, quantity: Math.min(item.quantity + 1, product.stock) }
            : item,
        )
      }

      return [
        ...currentCart,
        {
          productId: product.id,
          name: product.name,
          sku: product.sku,
          quantity: 1,
          pureGoldWeight,
          sourceGrossWeight: product.grossWeight,
          sourceNetWeight: product.netWeight,
          purity: product.purity,
          goldRatePer10g,
          labourRate: customerLabourRate,
          otherTaxRate: customerOtherTaxRate,
          discount: '0',
        },
      ]
    })
  }

  const addQuickSell = () => {
    const name = quickSellName.trim()
    const quantity = Math.floor(parseBillInput(quickSellQuantity))
    const grossWeight = parseBillInput(quickSellGrossWeight)
    const netWeight = parseBillInput(quickSellNetWeight)
    const purity = quickSellPurity.trim() || '916'
    let pureGoldWeight = 0
    try { pureGoldWeight = calculatePureGoldWeight(netWeight, purity) } catch {
      window.alert('Enter a valid item name, gross and net weight, purity, and quantity. Net weight cannot exceed gross weight.')
      return
    }
    if (!name || quantity < 1 || grossWeight <= 0 || netWeight <= 0 || netWeight > grossWeight) {
      window.alert('Enter a valid item name, gross and net weight, purity, and quantity. Net weight cannot exceed gross weight.')
      return
    }
    const productId = `quick-${Date.now()}`
    setCart((current) => [...current, {
      productId, name, sku: 'Quick sell', quantity,
      pureGoldWeight, sourceGrossWeight: grossWeight, sourceNetWeight: netWeight,
      purity, goldRatePer10g, labourRate: customerLabourRate, otherTaxRate: customerOtherTaxRate,
      discount: '0', quickSell: true, quickSellDescription: quickSellDescription.trim(),
    }])
    setQuickSellName('')
    setQuickSellDescription('')
    setQuickSellGrossWeight('')
    setQuickSellNetWeight('')
    setQuickSellPurity('916')
    setQuickSellQuantity('1')
  }

  const updateCartLine = (productId: string, changes: Partial<CartLine>) => {
    setCart((currentCart) =>
      currentCart.map((item) =>
        item.productId === productId ? { ...item, ...changes } : item,
      ),
    )
  }

  const increaseQuantity = (productId: string) => {
    const cartLine = cart.find((item) => item.productId === productId)
    if (cartLine?.quickSell) {
      setCart((current) => current.map((item) => item.productId === productId ? { ...item, quantity: item.quantity + 1 } : item))
      return
    }
    const product = products.find((item) => item.id === productId)
    if (!product) return

    setCart((currentCart) =>
      currentCart.map((item) =>
        item.productId === productId && item.quantity < product.stock
          ? { ...item, quantity: item.quantity + 1 }
          : item,
      ),
    )
  }

  const decreaseQuantity = (productId: string) => {
    setCart((currentCart) =>
      currentCart
        .map((item) =>
          item.productId === productId ? { ...item, quantity: item.quantity - 1 } : item,
        )
        .filter((item) => item.quantity > 0),
    )
  }

  const completeSale = async () => {
    if (cart.length === 0) return
    const invalidLine = cart.find((item) => {
      const rate = parseBillInput(item.goldRatePer10g)
      const labourRate = parseBillInput(item.labourRate)
      const otherTaxRate = parseBillInput(item.otherTaxRate)
      const discount = parseBillInput(item.discount)
      return (
        rate <= 0 ||
        labourRate < 0 ||
        labourRate > 100 ||
        otherTaxRate < 0 ||
        otherTaxRate > 100 ||
        discount < 0 ||
        [item.goldRatePer10g, item.labourRate, item.otherTaxRate, item.discount].some(
          (value) => value.trim() !== '' && !Number.isFinite(Number(value)),
        )
      )
    })
    if (invalidLine) {
      window.alert(`Check the billing values for ${invalidLine.name}. Gold rate must be greater than zero, rates must be between 0 and 100%, and discount cannot be negative.`)
      return
    }

    try {
      const response = await fetch('/api/quick-bill/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          items: cart.map((item) => ({
            productId: item.productId,
            ...(item.quickSell ? { quickSell: true, name: item.name, sku: item.sku } : {}),
            quantity: item.quantity,
            pureGoldWeight: item.pureGoldWeight,
            ...(item.quickSell ? { grossWeight: item.sourceGrossWeight, netWeight: item.sourceNetWeight, purity: item.purity, description: item.quickSellDescription } : {}),
            goldRatePer10g: parseBillInput(item.goldRatePer10g),
            discount: parseBillInput(item.discount),
            labourRate: parseBillInput(item.labourRate) / 100,
            otherTaxRate: parseBillInput(item.otherTaxRate) / 100,
          })),
          goldRatePer10g: parseBillInput(goldRatePer10g) > 0
            ? parseBillInput(goldRatePer10g)
            : parseBillInput(cart[0].goldRatePer10g),
          customerName,
          paymentMode,
          branchId: selectedBranchId || undefined,
        }),
      })

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(payload.message ?? 'Unable to complete the sale')
      }

      const payload = (await response.json()) as {
        invoiceId: string
        subtotal: number
        tax: number
        pureGoldWeight: number
        goldRatePer10g: number
        labourWeight: number
        otherTaxWeight: number
        billableWeight: number
        labourCharges: number
        otherTax: number
        total: number
        items: Array<{
          productId: string
          name: string
          sku: string
        quantity: number
          pureGoldWeight: number
          goldRatePer10g: number
          labourRate: number
          otherTaxRate: number
          discount: number
          unitPrice: number
          lineTotal: number
          lineLabourCharges: number
          lineOtherTax: number
        }>
      }

      const saleInvoice: Invoice = {
        id: payload.invoiceId,
        customer: customerName,
        paymentMode,
        status: 'Paid',
        subtotal: payload.subtotal,
        tax: payload.tax,
        pureGoldWeight: payload.pureGoldWeight,
        goldRatePer10g: payload.goldRatePer10g,
        labourCharges: payload.labourCharges,
        otherTax: payload.otherTax,
        total: payload.total,
        items: payload.items.map((item) => {
          const source = cart.find((cartItem) => cartItem.productId === item.productId)
            ?? cart.find((cartItem) => cartItem.quickSell && cartItem.name === item.name)
          return {
            productId: item.productId,
            name: item.name,
            sku: item.sku,
            quantity: item.quantity,
            pureGoldWeight: item.pureGoldWeight,
            sourceGrossWeight: source?.sourceGrossWeight ?? 0,
            sourceNetWeight: source?.sourceNetWeight ?? 0,
            purity: source?.purity ?? '',
            goldRatePer10g: String(item.goldRatePer10g),
            labourRate: String(item.labourRate * 100),
            otherTaxRate: String(item.otherTaxRate * 100),
            discount: String(item.discount),
            unitPrice: item.unitPrice,
            lineTotal: item.lineTotal,
            labourCharges: item.lineLabourCharges,
            otherTax: item.lineOtherTax,
          }
        }),
        timestamp: new Date().toISOString(),
      }

      const refreshedResponse = await fetch('/api/products')
      if (refreshedResponse.ok) {
        const refreshedPayload = (await refreshedResponse.json()) as {
          products?: Array<Record<string, unknown>>
        }

        const remoteProducts = refreshedPayload.products ?? []
        setProducts(
          remoteProducts.map((product) => ({
            id: String(product.id ?? ''),
            sku: String(product.sku ?? ''),
            barcode: String(product.barcode ?? ''),
            name: String(product.name ?? ''),
            category: String(product.category ?? ''),
            metal: String(product.metal ?? ''),
            purity: String(product.purity ?? ''),
            grossWeight: Number(product.grossWeight ?? 0),
            netWeight: Number(product.netMetalWeight ?? 0),
            makingCharge: Number(product.makingCharges ?? 0),
            sellPrice: Number(product.sellPrice ?? 0),
            stock: Number(product.stock ?? 0),
          })),
        )
      }

      setInvoices((currentInvoices) => [saleInvoice, ...currentInvoices])
      setCart([])
      setCustomerName('Walk-in customer')
      setPaymentMode('UPI')
      setActiveModule('Sales')
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to complete the sale')
    }
  }

  const recordPurchase = async () => {
    if (!purchaseProductName.trim() || purchaseQuantity <= 0 || purchaseGrossWeight < 0 || purchaseNetWeight < 0 || purchaseSellerAmount < 0) return

    try {
      const response = await fetch('/api/purchases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productName: purchaseProductName.trim(),
          category: purchaseCategory,
          metal: purchaseMetal,
          purity: purchasePurity,
          grossWeight: purchaseGrossWeight,
          netWeight: purchaseNetWeight,
          seller: purchaseSeller,
          invoiceNumber: purchaseInvoiceNumber,
          quantity: purchaseQuantity,
          unitWeight: purchaseGrossWeight,
          amountPaid: purchaseSellerAmount,
        }),
      })

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(payload.message ?? 'Unable to record purchase')
      }

      const payload = (await response.json()) as {
        purchase?: PurchaseEntry
      }

      const nextPurchase = payload.purchase
      if (nextPurchase) {
        setPurchases((current) => [nextPurchase, ...current])
      }

      const refreshedResponse = await fetch('/api/products')
      if (refreshedResponse.ok) {
        const refreshedPayload = (await refreshedResponse.json()) as {
          products?: Array<Record<string, unknown>>
        }

        const remoteProducts = refreshedPayload.products ?? []
        setProducts(
          remoteProducts.map((product) => ({
            id: String(product.id ?? ''),
            sku: String(product.sku ?? ''),
            barcode: String(product.barcode ?? ''),
            name: String(product.name ?? ''),
            category: String(product.category ?? ''),
            metal: String(product.metal ?? ''),
            purity: String(product.purity ?? ''),
            grossWeight: Number(product.grossWeight ?? 0),
            netWeight: Number(product.netMetalWeight ?? 0),
            makingCharge: Number(product.makingCharges ?? 0),
            sellPrice: Number(product.sellPrice ?? 0),
            stock: Number(product.stock ?? 0),
          })),
        )
      }

      setPurchaseProductName('')
      setPurchaseGrossWeight(0)
      setPurchaseNetWeight(0)
      setPurchaseSeller('')
      setPurchaseInvoiceNumber(`PO-${Date.now().toString().slice(-5)}`)
      setPurchaseQuantity(1)
      setPurchaseSellerAmount(0)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to record purchase')
    }
  }

  const returnInvoice = (invoiceId: string) => {
    setInvoices((currentInvoices) =>
      currentInvoices.map((invoice) => {
        if (invoice.id !== invoiceId) return invoice

        setProducts((currentProducts) =>
          currentProducts.map((product) => {
            const match = invoice.items.find((item) => item.productId === product.id)
            if (!match) return product
            return { ...product, stock: product.stock + match.quantity }
          }),
        )

        return { ...invoice, status: 'Returned' }
      }),
    )
  }

  const resetSupplierForm = () => {
    setEditingSupplierId(null)
    setSupplierForm({ name: '', company: '', phone: '', email: '' })
  }

  const resetCustomerForm = () => {
    setEditingCustomerId(null)
    setCustomerForm({ name: '', phone: '', email: '', tier: 'Retail', advanceAmount: '' })
  }

  const saveBranch = async () => {
    const payload = {
      name: branchForm.name.trim(),
      code: branchForm.code.trim(),
    }
    if (!payload.name || !payload.code) {
      window.alert('Enter a branch name and code.')
      return
    }

    try {
      const response = await fetch(
        editingBranchId ? `/api/branches/${editingBranchId}` : '/api/branches',
        {
          method: editingBranchId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      )
      const result = (await response.json()) as { branch?: Branch; message?: string }
      if (!response.ok) {
        throw new Error(result.message ?? 'Unable to save branch.')
      }
      if (!result.branch) {
        throw new Error('Branch was not returned by the API.')
      }

      const savedBranch = result.branch
      setBranches((current) =>
        current.some((branch) => branch.id === savedBranch.id)
          ? current.map((branch) => (branch.id === savedBranch.id ? savedBranch : branch))
          : [...current, savedBranch].sort((left, right) => left.name.localeCompare(right.name)),
      )
      setSelectedBranchId(savedBranch.id)
      setBranchForm({ name: '', code: '' })
      setEditingBranchId(null)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to save branch.')
    }
  }

  const executeStockTransfer = async () => {
    const fromBranch = branches.find((branch) => branch.id === currentTransferFromBranchId)
    const toBranch = branches.find((branch) => branch.id === currentTransferToBranchId)
    if (!currentTransferProductId || !fromBranch || !toBranch || transferQuantity <= 0 || fromBranch.id === toBranch.id) {
      window.alert('Select a product and a different destination branch before transferring stock.')
      return
    }

    try {
      const response = await fetch('/api/stock-transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: currentTransferProductId,
          fromBranch: fromBranch.name,
          toBranch: toBranch.name,
          quantity: transferQuantity,
          reason: transferReason,
        }),
      })

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(payload.message ?? 'Unable to process stock transfer')
      }

      const payload = (await response.json()) as { transfer?: StockTransfer }
      if (payload.transfer) {
        setStockTransfers((current) => [payload.transfer!, ...current])
      }

      setTransferQuantity(1)
      setTransferReason('Branch restock')
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to process stock transfer')
    }
  }

  const saveSupplier = async () => {
    const payload = {
      name: supplierForm.name.trim(),
      company: supplierForm.company.trim(),
      phone: supplierForm.phone.trim(),
      email: supplierForm.email.trim(),
    }

    if (!payload.name || !payload.company || !payload.phone) {
      window.alert('Supplier name, company, and phone are required.')
      return
    }

    const method = editingSupplierId ? 'PUT' : 'POST'
    const endpoint = editingSupplierId ? `/api/suppliers/${editingSupplierId}` : '/api/suppliers'

    try {
      const response = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const errorData = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(errorData.message ?? 'Unable to save supplier')
      }

      const result = (await response.json()) as { supplier?: Supplier }
      if (!result.supplier) {
        throw new Error('Supplier was not returned by the API')
      }

      setSuppliers((current) => {
        const existingIndex = current.findIndex((supplier) => supplier.id === result.supplier!.id)
        if (existingIndex >= 0) {
          const next = [...current]
          next[existingIndex] = result.supplier!
          return next
        }
        return [result.supplier!, ...current]
      })
      setSelectedSupplierId(result.supplier.id)

      resetSupplierForm()
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to save supplier')
    }
  }

  const recordSupplierTransaction = async () => {
    if (!selectedSupplierId) {
      window.alert('Select a supplier before recording a transaction.')
      return
    }
    if (supplierBaseWeight <= 0) {
      window.alert('Enter a gold weight greater than zero.')
      return
    }

    try {
      const response = await fetch(`/api/suppliers/${selectedSupplierId}/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: supplierTransactionType,
          reference: supplierTransactionReference.trim(),
          description: supplierTransactionDescription.trim(),
          baseWeight: supplierBaseWeight,
          purity: supplierTransactionType === 'bill' ? supplierTransactionPurity : '24K',
          labourRate: supplierTransactionType === 'bill' ? supplierTransactionLabourRate : 0,
          otherTaxRate: supplierTransactionType === 'bill' ? supplierTransactionOtherTaxRate : 0,
        }),
      })

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(payload.message ?? 'Unable to record supplier transaction')
      }

      const payload = (await response.json()) as {
        transaction?: SupplierTransaction
        supplierBalance?: number
      }
      if (!payload.transaction) {
        throw new Error('Supplier transaction was not returned by the API')
      }

      setSupplierTransactions((current) => [payload.transaction!, ...current])
      if (typeof payload.supplierBalance === 'number') {
        setSuppliers((current) =>
          current.map((supplier) =>
            supplier.id === selectedSupplierId
              ? {
                  ...supplier,
                  outstanding: payload.supplierBalance!,
                  lastOrderAt:
                    supplierTransactionType === 'bill'
                      ? payload.transaction!.createdAt
                      : supplier.lastOrderAt,
                }
              : supplier,
          ),
        )
      }
      setSupplierTransactionReference('')
      setSupplierTransactionDescription('')
      setSupplierTransactionWeight(0)
      setSupplierTransactionLabourRate(0)
      setSupplierTransactionOtherTaxRate(0)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to record supplier transaction')
    }
  }

  const saveCustomer = async () => {
    const payload = {
      name: customerForm.name.trim(),
      phone: customerForm.phone.trim(),
      email: customerForm.email.trim(),
      tier: customerForm.tier,
      advanceAmount: editingCustomerId ? 0 : Number(customerForm.advanceAmount) || 0,
    }

    if (!payload.name || !payload.phone) {
      window.alert('Customer name and phone are required.')
      return
    }

    const method = editingCustomerId ? 'PUT' : 'POST'
    const endpoint = editingCustomerId ? `/api/customers/${editingCustomerId}` : '/api/customers'

    try {
      const response = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const errorData = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(errorData.message ?? 'Unable to save customer')
      }

      const result = (await response.json()) as { customer?: Customer; transaction?: CustomerTransaction }
      if (!result.customer) {
        throw new Error('Customer was not returned by the API')
      }

      setCustomers((current) => {
        const existingIndex = current.findIndex((customer) => customer.id === result.customer!.id)
        if (existingIndex >= 0) {
          const next = [...current]
          next[existingIndex] = result.customer!
          return next
        }
        return [result.customer!, ...current]
      })
      if (result.transaction) setCustomerTransactions((current) => [result.transaction!, ...current])

      resetCustomerForm()
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to save customer')
    }
  }

  const recordCustomerTransaction = async () => {
    if (!selectedCustomerId) {
      window.alert('Select a customer before recording a credit transaction.')
      return
    }
    if (customerTransactionAmount <= 0) {
      window.alert('Enter an amount greater than zero.')
      return
    }

    try {
      const response = await fetch(`/api/customers/${selectedCustomerId}/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: customerTransactionType,
          amount: customerTransactionAmount,
          reference: customerTransactionReference.trim(),
          description: customerTransactionDescription.trim(),
        }),
      })

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(payload.message ?? 'Unable to record customer credit transaction')
      }

      const payload = (await response.json()) as {
        transaction?: CustomerTransaction
        transactions?: CustomerTransaction[]
        customerBalance?: number
      }
      const newTransactions = payload.transactions ?? (payload.transaction ? [payload.transaction] : [])
      if (!newTransactions.length) {
        throw new Error('Customer transaction was not returned by the API')
      }

      setCustomerTransactions((current) => [...newTransactions, ...current])
      if (typeof payload.customerBalance === 'number') {
        setCustomers((current) =>
          current.map((customer) =>
            customer.id === selectedCustomerId
              ? { ...customer, creditBalance: payload.customerBalance! }
              : customer,
          ),
        )
      }
      setCustomerTransactionAmount(0)
      setCustomerTransactionReference('')
      setCustomerTransactionDescription('')
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to record customer credit transaction')
    }
  }

  const editSupplier = (supplier: Supplier) => {
    setEditingSupplierId(supplier.id)
    setSupplierForm({
      name: supplier.name,
      company: supplier.company,
      phone: supplier.phone,
      email: supplier.email,
    })
  }

  const editCustomer = (customer: Customer) => {
    setEditingCustomerId(customer.id)
    setCustomerForm({
      name: customer.name,
      phone: customer.phone,
      email: customer.email,
      tier: customer.tier,
      advanceAmount: '',
    })
  }

  return (
    <div className="app-shell">
      {window.tijoriApp && (
        <button
          className="window-minimize"
          type="button"
          aria-label="Minimize Tijori to taskbar"
          title="Minimize to taskbar"
          onClick={() => window.tijoriApp?.minimize()}
        >
          <span aria-hidden="true">−</span>
        </button>
      )}
      {showStartupSplash && (
        <div className="startup-splash" role="status" aria-label="Loading Tijori Jewellery ERP">
          <div className="startup-content">
            <div className="startup-logo-frame">
              <span className="startup-orbit" />
              <img className="startup-logo" src="/tijori-brand.png" alt="Tijori Jewellery ERP" />
            </div>
            <span className="startup-caption">Preparing your workspace</span>
            <span className="startup-progress" aria-hidden="true">
              <span />
            </span>
          </div>
        </div>
      )}
      <aside className="sidebar">
        <div className="brand-block">
          <img className="brand-logo" src="/tijori-brand.png" alt="Tijori Jewellery ERP" />
        </div>

        <nav className="nav">
          {modules.map((module) => (
            <button
              key={module}
              type="button"
              className={module === activeModule ? 'nav-item active' : 'nav-item'}
              onClick={() => setActiveModule(module)}
            >
              <span>{module}</span>
            </button>
          ))}
        </nav>
        {webSession ? (
          <div className="workspace-card">
            <div className="workspace-card-shop" title={webSession.workspace.name}>
              <span className={liveConnected ? 'sync-live-dot live' : 'sync-live-dot'} title={liveConnected ? 'Live sync connected' : 'Reconnecting live sync...'} />
              {webSession.workspace.name}
            </div>
            <div className="workspace-card-user">
              <span title={webSession.user.email}>{webSession.user.name}</span>
              <span className="workspace-role-pill">{webSession.user.role}</span>
            </div>
            <div className="workspace-card-actions">
              <button type="button" onClick={() => setWorkspaceModalOpen(true)}>
                Workspace
              </button>
              <button
                type="button"
                className="workspace-signout"
                onClick={() => {
                  if (!window.confirm('Sign out of Tijori Jewellery ERP?')) return
                  void onLogout?.()
                }}
              >
                Sign out
              </button>
            </div>
          </div>
        ) : window.tijoriApp ? (
          <div className="workspace-card">
            <div className="workspace-card-shop">
              <span
                className={desktopSyncStatus.state === 'connected' ? 'sync-live-dot live' : 'sync-live-dot'}
                title={desktopSyncStatus.state === 'connected' ? 'Synced live with web server' : 'Local-only mode'}
              />
              {desktopSyncStatus.connected ? (desktopSyncStatus.workspaceName || 'Cloud Sync') : 'Local Desktop'}
            </div>
            <div className="workspace-card-user">
              <span>
                {desktopSyncStatus.state === 'connected'
                  ? 'Live · Synced'
                  : desktopSyncStatus.state === 'syncing'
                    ? 'Syncing...'
                    : desktopSyncStatus.state === 'offline'
                      ? 'Offline (will retry)'
                      : desktopSyncStatus.state === 'auth_error'
                        ? 'Sign in required'
                        : 'Not synced to web'}
              </span>
            </div>
            <div className="workspace-card-actions">
              <button type="button" onClick={() => setDesktopSyncModalOpen(true)}>
                Cloud Sync
              </button>
              <button
                type="button"
                className="workspace-signout"
                onClick={() => {
                  if (!window.confirm('Exit Tijori Jewellery ERP?')) return
                  window.tijoriApp?.exit()
                }}
              >
                Exit
              </button>
            </div>
          </div>
        ) : null}

      </aside>

      <main className="content">
        <header className="topbar">
          <div className="search-box">
            <span>⌕</span>
            <input
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Search SKU, barcode or product"
            />
          </div>

          <div className="topbar-actions">
            <label className="branch-picker">
              <span>Branch</span>
              <select
                aria-label="Active branch"
                value={selectedBranchId}
                onChange={(event) => setSelectedBranchId(event.target.value)}
              >
                <option value="">{branches.length ? 'Select a branch' : 'No branches yet'}</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>{branch.name}</option>
                ))}
              </select>
            </label>
            {activeModule === 'Dashboard' && (
              <button
                type="button"
                className="ghost-button"
                onClick={() => setBranchManagerOpen((open) => !open)}
              >
                Manage branches
              </button>
            )}
            <div className="notification-control">
            <button type="button" className="ghost-button notification-button" aria-expanded={notificationsOpen} onClick={() => { setNotificationsOpen((open) => !open); if (!notificationsOpen) setRateNotifications((items) => items.map((item) => ({ ...item, read: true }))) }}>
              Notifications{rateNotifications.some((item) => !item.read) && <span className="notification-dot" aria-label="Unread notifications" />}
            </button>
            {notificationsOpen && <section className="notification-popover" aria-label="Notifications"><div className="notification-heading"><strong>Notifications</strong><button type="button" onClick={() => setNotificationsOpen(false)} aria-label="Close notifications">×</button></div>{rateNotifications.length === 0 ? <p>No notifications yet. Gold rate moves and products with 3 or fewer items in stock will appear here.</p> : <ul>{rateNotifications.map((item) => <li key={item.id} className={`${item.direction} ${item.category}`}><strong>{item.category === 'stock' ? 'Low stock' : item.direction === 'up' ? 'Rate jumped' : 'Rate dropped'}</strong><span>{item.message}</span><small>{new Date(item.timestamp).toLocaleString('en-IN')}</small></li>)}</ul>}</section>}
            </div>
          </div>
        </header>

        {activeModule === 'Dashboard' && (
          <section className="page-shell">
            <div className="page-header">
              <div>
                <p className="eyebrow">Overview</p>
                <h1>Business dashboard</h1>
              </div>
              <button type="button" className="primary-button" onClick={() => setShowReportDialog(true)}>
                Export report
              </button>
            </div>

            {showReportDialog && (
              <div className="report-dialog-backdrop">
                <section
                  className="report-dialog panel"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="report-dialog-title"
                >
                  <h2 id="report-dialog-title">Print transaction report</h2>
                  <p>Choose a reporting period. The PDF will include sales, purchases, stock activity, supplier ledger, and customer ledger transactions.</p>
                  <div className="customer-field">
                    <label htmlFor="report-period">Report period</label>
                    <select
                      id="report-period"
                      value={reportPeriod}
                      onChange={(event) => setReportPeriod(event.target.value as ReportPeriod)}
                    >
                      <option value="week">Last 7 days</option>
                      <option value="month">Last 1 month</option>
                      <option value="twoMonths">Last 2 months</option>
                    </select>
                  </div>
                  <div className="report-dialog-actions">
                    <button type="button" className="ghost-button" onClick={() => setShowReportDialog(false)}>
                      Cancel
                    </button>
                    <button type="button" className="primary-button" onClick={() => void printTransactionReport()}>
                      Print report PDF
                    </button>
                  </div>
                </section>
              </div>
            )}

            {reportExportRecords && (
              <TransactionExportActions
                title={`Transaction report - ${reportPeriodLabels[reportPeriod]}`}
                records={reportExportRecords}
                autoOpen
                onClose={() => setReportExportRecords(null)}
              />
            )}

            {branchManagerOpen && (
              <div className="panel branch-management-panel">
                <div className="panel-header">
                  <h3>Branches</h3>
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => {
                      setBranchManagerOpen(false)
                      setBranchForm({ name: '', code: '' })
                      setEditingBranchId(null)
                    }}
                  >
                    Close
                  </button>
                </div>
                <div className="branch-management-layout">
                  <div className="branch-list">
                    {branches.length === 0 ? (
                      <p className="empty-state">No branches yet. Add your first branch to get started.</p>
                    ) : (
                      branches.map((branch) => (
                        <div className="branch-list-item" key={branch.id}>
                          <div>
                            <strong>{branch.name}</strong>
                            <span>{branch.code}</span>
                          </div>
                          <button
                            type="button"
                            className="ghost-button small-button"
                            onClick={() => {
                              setEditingBranchId(branch.id)
                              setBranchForm({ name: branch.name, code: branch.code })
                            }}
                          >
                            Edit
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="branch-form">
                    <h4>{editingBranchId ? 'Edit branch' : 'Add branch'}</h4>
                    <div className="customer-field">
                      <label htmlFor="branch-name">Branch name</label>
                      <input
                        id="branch-name"
                        value={branchForm.name}
                        onChange={(event) => setBranchForm((current) => ({ ...current, name: event.target.value }))}
                        maxLength={100}
                      />
                    </div>
                    <div className="customer-field">
                      <label htmlFor="branch-code">Branch code</label>
                      <input
                        id="branch-code"
                        value={branchForm.code}
                        onChange={(event) => setBranchForm((current) => ({ ...current, code: event.target.value }))}
                        maxLength={20}
                      />
                    </div>
                    <div className="branch-form-actions">
                      <button type="button" className="primary-button" onClick={saveBranch}>
                        {editingBranchId ? 'Save changes' : 'Add branch'}
                      </button>
                      {editingBranchId && (
                        <button
                          type="button"
                          className="ghost-button"
                          onClick={() => {
                            setEditingBranchId(null)
                            setBranchForm({ name: '', code: '' })
                          }}
                        >
                          Cancel edit
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="kpi-grid">
              <article className="stat-card gold">
                <span>Today&apos;s sales</span>
                <strong>{formatCurrency(totalSales)}</strong>
                <small>{invoices.length ? `${invoices.length} sales this session` : 'No sales recorded yet'}</small>
              </article>
              <article className="stat-card">
                <span>Gross margin</span>
                <strong>{formatCurrency(todaysGrossMargin)}</strong>
                <small>Other taxes from today&apos;s completed sales</small>
              </article>
              <article className="stat-card">
                <span>Jewellery weight in stock</span>
                <strong>{formatGoldWeight(inventoryGrossWeight)}</strong>
                <small>Pure gold content: {formatGoldWeight(inventoryGoldWeight)} · {products.length} catalogue items</small>
              </article>
              <article className="stat-card warning">
                <span>Low stock alerts</span>
                <strong>{lowStockItems}</strong>
                <small>Reorder planning</small>
              </article>
            </div>

            <div className="panel-grid">
              <div className="panel">
                <h3>Sales summary</h3>
                <ul className="metrics-list">
                  <li>
                    <span>Cash</span>
                    <strong>{formatCurrency(invoices.filter((invoice) => invoice.paymentMode === 'Cash').reduce((sum, invoice) => sum + invoice.total, 0))}</strong>
                  </li>
                  <li>
                    <span>UPI</span>
                    <strong>{formatCurrency(invoices.filter((invoice) => invoice.paymentMode === 'UPI').reduce((sum, invoice) => sum + invoice.total, 0))}</strong>
                  </li>
                  <li>
                    <span>Card</span>
                    <strong>{formatCurrency(invoices.filter((invoice) => invoice.paymentMode === 'Card').reduce((sum, invoice) => sum + invoice.total, 0))}</strong>
                  </li>
                </ul>
              </div>

              <div className="panel">
                <TransactionExportActions
                  title="Sales invoices"
                  records={invoices.map((invoice) => ({
                    Invoice: invoice.id,
                    Customer: invoice.customer,
                    Date: new Date(invoice.timestamp).toLocaleString(),
                    Payment: invoice.paymentMode,
                    Status: invoice.status,
                    Total: invoice.total,
                  }))}
                />
                <ul className="invoice-list">
                  {invoices.length === 0 ? (
                    <li><div><strong>No invoices yet</strong><span>Completed sales will appear here.</span></div></li>
                  ) : invoices.slice(0, 4).map((invoice) => (
                      <li key={invoice.id}>
                        <div>
                          <strong>{invoice.id}</strong>
                          <span>{invoice.customer}</span>
                        </div>
                        <span>{formatCurrency(invoice.total)}</span>
                      </li>
                    ))}
                </ul>
              </div>

              <div className="panel">
                <h3>Stock movement log</h3>
                <TransactionExportActions
                  title="Stock movements"
                  records={stockMovements.map((movement) => ({
                    Date: new Date(movement.createdAt).toLocaleString(),
                    Product: movement.productName,
                    Direction: movement.direction === 'in' ? 'Stock in' : 'Stock out',
                    Quantity: movement.quantity,
                    Reason: movement.reason,
                    Reference: movement.reference,
                  }))}
                />
                <ul className="invoice-list">
                  {stockMovements.length === 0 ? (
                    <li>
                      <div>
                        <strong>No movements yet</strong>
                        <span>Adjust inventory to see updates here.</span>
                      </div>
                    </li>
                  ) : (
                    stockMovements.slice(0, 4).map((movement) => (
                      <li key={movement.id}>
                        <div>
                          <strong>{movement.productName}</strong>
                          <span>
                            {movement.direction === 'in' ? 'Purchase' : 'Sale'} · {movement.reference}
                          </span>
                        </div>
                        <span>
                          {movement.direction === 'in' ? '+' : '-'}
                          {movement.quantity}
                        </span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>
          </section>
        )}

        {activeModule === 'Inventory' && (
          <section className="page-shell">
            <div className="page-header">
              <div>
                <p className="eyebrow">Catalogue</p>
                <h1>Inventory & products</h1>
              </div>
              <button type="button" className="primary-button" onClick={openNewProductForm}>
                Add product
              </button>
            </div>

            {productFormOpen && (
              <div className="panel product-form-panel">
                <div className="panel-header">
                  <h3>{editingProductId ? 'Edit catalogue item' : 'Add catalogue item'}</h3>
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => {
                      setProductFormOpen(false)
                      setEditingProductId(null)
                    }}
                  >
                    Cancel
                  </button>
                </div>
                <div className="product-form-grid">
                  <div className="product-image-editor">
                    <ProductImage
                      product={{
                        imageUrl: productForm.imageUrl,
                        category: productForm.category,
                        name: productForm.name || `${productForm.category} jewellery`,
                      }}
                      className="product-form-preview"
                    />
                    <label className="image-picker-button">
                      Choose product photo
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={(event) => {
                          selectProductImage(event.currentTarget.files?.[0])
                          event.currentTarget.value = ''
                        }}
                      />
                    </label>
                    <small>JPEG, PNG, or WebP · maximum 1.5 MB. A catalogue illustration is used if no photo is chosen.</small>
                    {productForm.imageUrl && (
                      <button
                        type="button"
                        className="ghost-button small-button"
                        onClick={() => setProductForm((current) => ({ ...current, imageUrl: null }))}
                      >
                        Use catalogue illustration
                      </button>
                    )}
                  </div>
                  <div className="product-form-fields">
                    <div className="payment-row">
                      <div className="customer-field">
                        <label>Product name</label>
                        <input value={productForm.name} onChange={(event) => setProductForm((current) => ({ ...current, name: event.target.value }))} />
                      </div>
                      <div className="customer-field">
                        <label>SKU</label>
                        <input value={productForm.sku} onChange={(event) => setProductForm((current) => ({ ...current, sku: event.target.value }))} />
                      </div>
                    </div>
                    <div className="payment-row">
                      <div className="customer-field">
                        <label>Category</label>
                        <select value={productForm.category} onChange={(event) => setProductForm((current) => ({ ...current, category: event.target.value }))}>
                          {!jewelleryCategories.includes(productForm.category) && <option value={productForm.category}>{productForm.category}</option>}
                          {jewelleryCategories.map((category) => <option key={category} value={category}>{category}</option>)}
                        </select>
                      </div>
                      <div className="customer-field">
                        <label>Barcode</label>
                        <input value={productForm.barcode} onChange={(event) => setProductForm((current) => ({ ...current, barcode: event.target.value }))} />
                      </div>
                    </div>
                    <div className="payment-row">
                      <div className="customer-field">
                        <label>Metal</label>
                        <input value={productForm.metal} onChange={(event) => setProductForm((current) => ({ ...current, metal: event.target.value }))} />
                      </div>
                      <div className="customer-field">
                        <label>Purity</label>
                        <input value={productForm.purity} onChange={(event) => setProductForm((current) => ({ ...current, purity: event.target.value }))} placeholder="916" />
                      </div>
                    </div>
                    <div className="payment-row">
                      <div className="customer-field">
                        <label>Gross weight (g)</label>
                        <input type="number" min={0} step={0.01} value={productForm.grossWeight} onChange={(event) => setProductForm((current) => ({ ...current, grossWeight: event.target.value }))} />
                      </div>
                      <div className="customer-field">
                        <label>Net weight (g)</label>
                        <input type="number" min={0} step={0.01} value={productForm.netMetalWeight} onChange={(event) => setProductForm((current) => ({ ...current, netMetalWeight: event.target.value }))} />
                      </div>
                    </div>
                    <div className="payment-row">
                      <div className="customer-field">
                        <label>Making charge</label>
                        <input type="number" min={0} step={0.01} value={productForm.makingCharge} onChange={(event) => setProductForm((current) => ({ ...current, makingCharge: event.target.value }))} />
                      </div>
                      <div className="customer-field">
                        <label>Price</label>
                        <input type="number" min={0} step={0.01} value={productForm.sellPrice} onChange={(event) => setProductForm((current) => ({ ...current, sellPrice: event.target.value }))} />
                      </div>
                      <div className="customer-field">
                        <label>Stock quantity</label>
                        <input type="number" min={0} step={1} value={productForm.stock} onChange={(event) => setProductForm((current) => ({ ...current, stock: event.target.value }))} />
                        {!editingProductId && <small>To restock a sold-out item, use its original SKU and enter the new quantity.</small>}
                      </div>
                    </div>
                    <button type="button" className="primary-button" onClick={saveProduct}>
                      {editingProductId ? 'Save changes' : 'Save product'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="panel-grid">
              <div className="panel">
                <h3>Stock transfer</h3>
                <div className="customer-field">
                  <label>Product</label>
                  <select value={currentTransferProductId} onChange={(event) => setTransferProductId(event.target.value)}>
                    {products.map((product) => (
                      <option key={product.id} value={product.id}>{product.name}</option>
                    ))}
                  </select>
                </div>
                <div className="payment-row">
                  <div className="customer-field">
                    <label>From</label>
                    <select
                      value={currentTransferFromBranchId}
                      onChange={(event) => setTransferFromBranchId(event.target.value)}
                      disabled={branches.length === 0}
                    >
                      <option value="">Select source branch</option>
                      {branches.map((branch) => (
                        <option key={branch.id} value={branch.id}>{branch.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="customer-field">
                    <label>To</label>
                    <select
                      value={currentTransferToBranchId}
                      onChange={(event) => setTransferToBranchId(event.target.value)}
                      disabled={branches.length < 2}
                    >
                      <option value="">Select destination branch</option>
                      {branches.map((branch) => (
                        <option key={branch.id} value={branch.id}>{branch.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="payment-row">
                  <div className="customer-field">
                    <label>Quantity</label>
                    <input
                      type="number"
                      min={1}
                      value={transferQuantity}
                      onChange={(event) => setTransferQuantity(Number(event.target.value) || 1)}
                    />
                  </div>
                  <div className="customer-field">
                    <label>Reason</label>
                    <input value={transferReason} onChange={(event) => setTransferReason(event.target.value)} />
                  </div>
                </div>
                <button type="button" className="primary-button full-width" onClick={executeStockTransfer}>
                  {branches.length < 2 ? 'Add two branches to transfer stock' : 'Transfer stock'}
                </button>
              </div>

              <div className="panel">
                <h3>Recent transfers</h3>
                <TransactionExportActions
                  title="Stock transfers"
                  records={stockTransfers.map((transfer) => ({
                    Date: new Date(transfer.createdAt).toLocaleString(),
                    Product: transfer.productName,
                    From: transfer.fromBranch,
                    To: transfer.toBranch,
                    Quantity: transfer.quantity,
                    Reason: transfer.reason,
                  }))}
                />
                <ul className="invoice-list">
                  {stockTransfers.length === 0 ? (
                    <li>
                      <div>
                        <strong>No transfers logged</strong>
                        <span>Branch movements will appear here.</span>
                      </div>
                    </li>
                  ) : (
                    stockTransfers.slice(0, 6).map((transfer) => (
                      <li key={transfer.id}>
                        <div>
                          <strong>{transfer.productName}</strong>
                          <span>
                            {transfer.fromBranch} → {transfer.toBranch} · {transfer.reason}
                          </span>
                        </div>
                        <span>{transfer.quantity} pcs</span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>

            <div className="panel inventory-table-panel" style={{ marginTop: '1.5rem' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>SKU</th>
                    <th>Net weight</th>
                    <th>Pure gold weight</th>
                    <th>Stock</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {products.every((product) => product.stock <= 0) ? (
                    <tr><td colSpan={7} className="empty-state">No items are currently in stock. Add a product and quantity to begin.</td></tr>
                  ) : products.filter((product) => product.stock > 0).map((product) => (
                    <tr key={product.id}>
                      <td>
                        <div className="product-cell">
                          <ProductImage product={product} />
                          <div>
                            <strong>{product.name}</strong>
                            <small>{product.category}</small>
                          </div>
                        </div>
                      </td>
                      <td>{product.sku}</td>
                      <td>{formatGoldWeight(product.netWeight)}</td>
                      <td>{formatGoldWeight(getPureGoldWeight(product))}</td>
                      <td>{product.stock}</td>
                      <td>
                        <span className={product.stock <= 3 ? 'status-badge low' : 'status-badge ok'}>
                          {product.stock <= 3 ? 'Low stock' : 'Available'}
                        </span>
                      </td>
                      <td>
                        <button type="button" className="ghost-button small-button" onClick={() => openEditProductForm(product)}>
                          Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {activeModule === 'Purchases' && (
          <section className="page-shell">
            <div className="page-header">
              <div>
                <p className="eyebrow">Procurement</p>
                <h1>Purchase ledger</h1>
              </div>
              <button type="button" className="primary-button" onClick={recordPurchase}>
                Save purchase
              </button>
            </div>

            <div className="panel-grid">
              <div className="panel">
                <h3>Record item bought from customer</h3>
                <div className="customer-field">
                  <label>Product name / description</label>
                  <input value={purchaseProductName} onChange={(event) => setPurchaseProductName(event.target.value)} />
                </div>
                <div className="customer-field">
                  <label>Customer / seller</label>
                  <input value={purchaseSeller} onChange={(event) => setPurchaseSeller(event.target.value)} />
                </div>
                <div className="customer-field">
                  <label>Reference</label>
                  <input value={purchaseInvoiceNumber} onChange={(event) => setPurchaseInvoiceNumber(event.target.value)} />
                </div>
                <div className="payment-row">
                  <div className="customer-field"><label>Category</label><select value={purchaseCategory} onChange={(event) => setPurchaseCategory(event.target.value)}>{jewelleryCategories.map((category) => <option key={category}>{category}</option>)}</select></div>
                  <div className="customer-field"><label>Metal</label><input value={purchaseMetal} onChange={(event) => setPurchaseMetal(event.target.value)} /></div>
                  <div className="customer-field"><label>Purity</label><input value={purchasePurity} onChange={(event) => setPurchasePurity(event.target.value)} /></div>
                </div>
                <div className="payment-row">
                  <div className="customer-field">
                    <label>Quantity</label>
                    <input
                      type="number"
                      min={1}
                      value={purchaseQuantity}
                      onChange={(event) => setPurchaseQuantity(Number(event.target.value) || 1)}
                    />
                  </div>
                  <div className="customer-field"><label>Net weight (g)</label><input type="number" min={0} step={0.001} value={purchaseNetWeight} onChange={(event) => setPurchaseNetWeight(Number(event.target.value) || 0)} /></div>
                  <div className="customer-field">
                    <label>Gross weight (g)</label>
                    <input
                      type="number"
                      min={0}
                      step={0.001}
                      value={purchaseGrossWeight}
                      onChange={(event) => setPurchaseGrossWeight(Number(event.target.value) || 0)}
                    />
                  </div>
                  <div className="customer-field">
                    <label>Agreed amount to pay (₹)</label>
                    <input
                      type="number"
                      min={0}
                      step={0.01}
                      value={purchaseSellerAmount}
                      onChange={(event) => setPurchaseSellerAmount(Number(event.target.value) || 0)}
                    />
                  </div>
                </div>
                <div className="bill-total-row">
                  <span>Total weight · seller amount</span>
                  <strong>{formatGoldWeight(purchaseQuantity * purchaseGrossWeight)} · {formatCurrency(purchaseSellerAmount)}</strong>
                </div>
              </div>

              <div className="panel">
                <h3>Recent purchases</h3>
                <TransactionExportActions
                  title="Purchase transactions"
                  records={purchases.map((purchase) => ({
                    Date: new Date(purchase.createdAt).toLocaleString(),
                    Product: purchase.productName,
                    Seller: purchase.supplier,
                    Reference: purchase.invoiceNumber,
                    Quantity: purchase.quantity,
                    'Gross weight (g)': purchase.grossWeight ?? purchase.unitWeight,
                    'Net weight (g)': purchase.netWeight ?? '',
                    'Amount paid': purchase.totalAmount,
                    'Total amount': purchase.totalAmount,
                  }))}
                />
                <ul className="invoice-list">
                  {purchases.length === 0 ? (
                    <li>
                      <div>
                        <strong>No purchases recorded</strong>
                        <span>Items bought from customers will appear here.</span>
                      </div>
                    </li>
                  ) : (
                    purchases.slice(0, 6).map((purchase) => (
                      <li key={purchase.id}>
                        <div>
                          <strong>{purchase.productName}</strong>
                          <span>
                            {purchase.invoiceNumber} · {purchase.supplier}
                          </span>
                        </div>
                        <span>{purchase.quantity} × {formatGoldWeight(purchase.unitWeight)} · {formatCurrency(purchase.totalAmount)}</span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>
          </section>
        )}

        {activeModule === 'Quick Bill' && (
          <section className="page-shell quick-shell">
            <div className="quick-product-panel panel">
              <div className="panel-header">
                <h3>Tijori POS</h3>
                <span>Counter 01</span>
              </div>

              <div className="search-strip">
                <input
                  value={searchTerm}
                  onChange={(event) => setSearchTerm(event.target.value)}
                  placeholder="Scan barcode or search SKU..."
                />
              </div>

              <div className="product-list">
                {visibleProducts.length === 0 && (
                  <p className="empty-state">{searchTerm.trim() ? 'No in-stock products match your search.' : 'No products are currently in stock.'}</p>
                )}
                {visibleProducts.map((product) => {
                  const inBill = cart.find((item) => item.productId === product.id)?.quantity ?? 0
                  const validWeight = tryGetPureGoldWeight(product) !== null
                  const disabledReason = product.stock <= 0
                    ? 'Out of stock'
                    : !validWeight
                      ? 'Fix net weight or purity'
                      : inBill >= product.stock
                        ? `Stock limit reached · ${inBill}/${product.stock}`
                        : `Add to bill · ${inBill}/${product.stock} in bill`
                  return (
                  <button key={product.id} type="button" className="product-card" onClick={() => addToCart(product)}>
                    <div className="product-card-info">
                      <ProductImage product={product} />
                      <div>
                        <strong>{product.name}</strong>
                        <small>
                          {product.sku} · {formatGoldWeight(product.netWeight)} net
                        </small>
                      </div>
                    </div>
                    <div className="product-card-meta">
                      <span>{product.purity} purity</span>
                      <strong>{validWeight ? `${formatGoldWeight(getPureGoldWeight(product))} pure gold` : 'Invalid weight / purity'}</strong>
                      <small>{disabledReason}</small>
                    </div>
                  </button>
                  )
                })}
              </div>
              <div className="quick-sell-form">
                <h3>Quick Sell · item outside inventory</h3>
                <div className="quick-sell-fields">
                  <input aria-label="Quick sell customer name" value={customerName} onChange={(event) => setCustomerName(event.target.value)} placeholder="Customer name" />
                  <input aria-label="Quick sell item name" value={quickSellName} onChange={(event) => setQuickSellName(event.target.value)} placeholder="Item name" />
                  <input aria-label="Quick sell item description" value={quickSellDescription} onChange={(event) => setQuickSellDescription(event.target.value)} placeholder="Description / type" />
                  <input aria-label="Quick sell gross weight in grams" type="number" min="0" step="0.001" value={quickSellGrossWeight} onChange={(event) => setQuickSellGrossWeight(event.target.value)} placeholder="Gross weight (g)" />
                  <input aria-label="Quick sell net weight in grams" type="number" min="0" step="0.001" value={quickSellNetWeight} onChange={(event) => setQuickSellNetWeight(event.target.value)} placeholder="Net weight (g)" />
                  <input aria-label="Quick sell purity" value={quickSellPurity} onChange={(event) => setQuickSellPurity(event.target.value)} placeholder="Purity (e.g. 916)" />
                  <input aria-label="Quick sell quantity" type="number" min="1" step="1" value={quickSellQuantity} onChange={(event) => setQuickSellQuantity(event.target.value)} placeholder="Qty" />
                  <button type="button" className="primary-button" onClick={addQuickSell}>Add item</button>
                </div>
              </div>
            </div>

            <div className="bill-panel panel">
              <div className="bill-header">
                <div>
                  <p className="eyebrow">Counter billing</p>
                  <h3>Customer receipt</h3>
                </div>
                <span className="status-pill">Awaiting payment</span>
              </div>

              <div className="customer-field">
                <label>Customer</label>
                <input value={customerName} onChange={(event) => setCustomerName(event.target.value)} />
              </div>

              <div className="payment-row">
                <label>Payment</label>
                <select value={paymentMode} onChange={(event) => setPaymentMode(event.target.value)}>
                  <option value="Cash">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="Card">Card</option>
                  <option value="Bank transfer">Bank transfer</option>
                </select>
              </div>

              <p className="billing-defaults-note">
                Set rates for this bill and products added next. Edit individual product values below.
              </p>

              <div className="billing-defaults-grid">
                <div className="customer-field">
                  <label>Default labour %</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="8"
                    value={customerLabourRate}
                    onChange={(event) => {
                      const value = event.target.value
                      setCustomerLabourRate(value)
                      setCart((current) => current.map((item) => ({ ...item, labourRate: value })))
                    }}
                  />
                </div>

                <div className="customer-field">
                  <label>Default other taxes %</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0"
                    value={customerOtherTaxRate}
                    onChange={(event) => {
                      const value = event.target.value
                      setCustomerOtherTaxRate(value)
                      setCart((current) => current.map((item) => ({ ...item, otherTaxRate: value })))
                    }}
                  />
                </div>

                <div className="customer-field">
                  <label>Default gold rate (₹ / 10 g)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Enter rate"
                    value={goldRatePer10g}
                    onChange={(event) => {
                      const value = event.target.value
                      setGoldRatePer10g(value)
                      setCart((current) => current.map((item) => ({ ...item, goldRatePer10g: value })))
                    }}
                  />
                </div>
              </div>

              <div className="invoice-lines">
                {cartLineBills.length === 0 ? (
                  <p className="empty-state">Scan or add a product to start the bill.</p>
                ) : (
                  cartLineBills.map(({ item, itemBill }) => (
                    <div key={item.productId} className="line-item">
                      <div className="line-item-heading">
                        <div>
                          <strong>{item.name}</strong>
                          <small>
                            {item.quickSell
                              ? `Quick sell · ${item.quickSellDescription || 'outside inventory'} · ${formatGoldWeight(item.sourceGrossWeight)} gross · ${formatGoldWeight(item.sourceNetWeight)} net · ${formatPurityLabel(item.purity)} · ${formatGoldWeight(item.pureGoldWeight * item.quantity)} pure gold`
                              : `${item.sku} · ${formatGoldWeight(item.sourceGrossWeight)} gross · ${formatGoldWeight(item.sourceNetWeight)} net · ${formatPurityLabel(item.purity)} · ${formatGoldWeight(item.pureGoldWeight * item.quantity)} pure gold`}
                          </small>
                        </div>
                        <div className="line-controls">
                          <button type="button" aria-label={`Decrease ${item.name} quantity`} onClick={() => decreaseQuantity(item.productId)}>
                            −
                          </button>
                          <span>{item.quantity}</span>
                          <button type="button" aria-label={`Increase ${item.name} quantity`} onClick={() => increaseQuantity(item.productId)}>
                            +
                          </button>
                        </div>
                      </div>

                      <div className="line-billing-fields">
                        <label>
                          Pure gold weight (g)
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`${item.name} pure gold weight`}
                            value={String(item.pureGoldWeight)}
                            onChange={(event) => updateCartLine(item.productId, { pureGoldWeight: Math.max(0, parseBillInput(event.target.value)) })}
                          />
                        </label>
                        <label>
                          Labour %
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            aria-label={`${item.name} labour percentage`}
                            value={item.labourRate}
                            onChange={(event) => updateCartLine(item.productId, { labourRate: event.target.value })}
                          />
                        </label>
                        <label>
                          Other taxes %
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            aria-label={`${item.name} other tax percentage`}
                            value={item.otherTaxRate}
                            onChange={(event) => updateCartLine(item.productId, { otherTaxRate: event.target.value })}
                          />
                        </label>
                        <label>
                          Discount (₹)
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            aria-label={`${item.name} discount amount`}
                            value={item.discount}
                            onChange={(event) => updateCartLine(item.productId, { discount: event.target.value })}
                          />
                        </label>
                      </div>

                      <small>Labour charge: {formatCurrency(itemBill.labourCharges)} · Other charges: {formatCurrency(itemBill.otherTax)}</small>
                      <strong className="line-item-total">Line total: {formatCurrency(itemBill.total)}</strong>
                    </div>
                  ))
                )}
              </div>

              <div className="totals-box">
                <div>
                  <span>Pure gold weight</span>
                  <strong>{formatGoldWeight(subtotalWeight)}</strong>
                </div>
                <div>
                  <span>Gold value at per-product rates</span>
                  <strong>{formatCurrency(bill.subtotal)}</strong>
                </div>
                <div>
                  <span>Labour · {formatGoldWeight(bill.labourWeight)}</span>
                  <strong>{formatCurrency(bill.labourCharges)}</strong>
                </div>
                <div>
                  <span>Other taxes · {formatGoldWeight(bill.otherTaxWeight)}</span>
                  <strong>{formatCurrency(bill.otherTax)}</strong>
                </div>
                <div>
                  <span>Billable gold weight</span>
                  <strong>{formatGoldWeight(bill.billableWeight)}</strong>
                </div>
                <div className="grand-total">
                  <span>Grand total</span>
                  <strong>{formatCurrency(bill.total)}</strong>
                </div>
              </div>

              <button type="button" className="primary-button full-width" onClick={completeSale}>
                Complete Sale & View Bill
              </button>
            </div>
          </section>
        )}

        {activeModule === 'Sales' && (
          <section className="page-shell">
            <div className="page-header">
              <div>
                <p className="eyebrow">Sales ledger</p>
                <h1>Invoices and returns</h1>
              </div>
            </div>

            <div className="panel">
              <TransactionExportActions
                title="Sales invoices"
                records={invoices.map((invoice) => ({
                  Invoice: invoice.id,
                  Customer: invoice.customer,
                  Date: new Date(invoice.timestamp).toLocaleString(),
                  Payment: invoice.paymentMode,
                  Status: invoice.status,
                  'Gold weight (g)': invoice.pureGoldWeight,
                  Subtotal: invoice.subtotal,
                  Tax: invoice.tax,
                  Total: invoice.total,
                }))}
              />
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Customer</th>
                    <th>Amount</th>
                    <th>Payment</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.length === 0 ? (
                    <tr><td colSpan={6} className="empty-state">No sales recorded yet.</td></tr>
                  ) : invoices.map((invoice) => (
                    <tr key={invoice.id}>
                      <td>{invoice.id}</td>
                      <td>{invoice.customer}</td>
                      <td>{formatCurrency(invoice.total)}</td>
                      <td>{invoice.paymentMode}</td>
                      <td>
                        <span className={invoice.status === 'Returned' ? 'status-badge low' : 'status-badge ok'}>
                          {invoice.status}
                        </span>
                      </td>
                      <td>
                        <div className="bill-actions">
                          <TransactionExportActions
                            title={`Invoice ${invoice.id}`}
                            records={[{
                              Invoice: invoice.id,
                              Date: new Date(invoice.timestamp).toLocaleString(),
                              Customer: invoice.customer,
                              Payment: invoice.paymentMode,
                              Status: invoice.status,
                              Items: invoice.items.map((item) =>
                                `${item.name} (${item.sku}), qty ${item.quantity}, net weight ${item.sourceNetWeight.toFixed(3)} g each, ${formatPurityLabel(item.purity)} purity, pure gold ${calculatePureGoldWeight(item.sourceNetWeight, item.purity).toFixed(3)} g each, billed pure gold ${(item.pureGoldWeight * item.quantity).toFixed(3)} g, rate ${item.goldRatePer10g}, discount ${item.discount}, line total ${item.lineTotal}`,
                              ).join(' | '),
                              'Pure gold weight (g)': invoice.pureGoldWeight,
                              Subtotal: invoice.subtotal,
                              'Labour charges': invoice.labourCharges,
                              'Other taxes': invoice.otherTax,
                              'Total tax': invoice.tax,
                              Total: invoice.total,
                            }]}
                          />
                          {invoice.status === 'Paid' && (
                            <button type="button" className="ghost-button small-button" onClick={() => returnInvoice(invoice.id)}>
                              Return
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {activeModule === 'Suppliers' && (
          <section className="page-shell">
            <div className="page-header">
              <div>
                <p className="eyebrow">Procurement masters</p>
                <h1>Suppliers</h1>
              </div>
            </div>

            <nav className="section-tabs" aria-label="Supplier sections">
              <button
                type="button"
                className={supplierTab === 'directory' ? 'section-tab active' : 'section-tab'}
                onClick={() => setSupplierTab('directory')}
              >
                Supplier directory
              </button>
              <button
                type="button"
                className={supplierTab === 'billing' ? 'section-tab active' : 'section-tab'}
                onClick={() => setSupplierTab('billing')}
              >
                Billing & transactions
              </button>
            </nav>

            {supplierTab === 'directory' ? (
              <div className="panel-grid">
                <div className="panel">
                  <h3>{editingSupplierId ? 'Edit supplier' : 'Add supplier'}</h3>
                  <div className="customer-field">
                    <label>Supplier name</label>
                    <input value={supplierForm.name} onChange={(event) => setSupplierForm((current) => ({ ...current, name: event.target.value }))} />
                  </div>
                  <div className="customer-field">
                    <label>Company</label>
                    <input value={supplierForm.company} onChange={(event) => setSupplierForm((current) => ({ ...current, company: event.target.value }))} />
                  </div>
                  <div className="customer-field">
                    <label>Phone</label>
                    <input value={supplierForm.phone} onChange={(event) => setSupplierForm((current) => ({ ...current, phone: event.target.value }))} />
                  </div>
                  <div className="customer-field">
                    <label>Email</label>
                    <input value={supplierForm.email} onChange={(event) => setSupplierForm((current) => ({ ...current, email: event.target.value }))} />
                  </div>
                  <div className="payment-row">
                    <button type="button" className="primary-button" onClick={saveSupplier}>
                      {editingSupplierId ? 'Update supplier' : 'Save supplier'}
                    </button>
                    {editingSupplierId && (
                      <button type="button" className="ghost-button" onClick={resetSupplierForm}>
                        Cancel
                      </button>
                    )}
                  </div>
                </div>

                <div className="panel supplier-table-panel">
                  <h3>Supplier directory</h3>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Supplier</th>
                        <th>Phone</th>
                        <th>Last bill</th>
                        <th>Gold due</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {suppliers.length === 0 ? (
                        <tr><td colSpan={5} className="empty-state">No suppliers yet. Add your first supplier to begin.</td></tr>
                      ) : suppliers.map((supplier) => (
                        <tr key={supplier.id}>
                          <td>
                            <div>
                              <strong>{supplier.name}</strong>
                              <small>{supplier.company}</small>
                            </div>
                          </td>
                          <td>{supplier.phone}</td>
                          <td>{new Date(supplier.lastOrderAt).toLocaleDateString()}</td>
                      <td>{formatSupplierBalance(supplier.outstanding)}</td>
                          <td>
                            <div className="supplier-actions">
                              <button
                                type="button"
                                className="ghost-button small-button"
                                onClick={() => {
                                  setSelectedSupplierId(supplier.id)
                                  setSupplierTab('billing')
                                }}
                              >
                                Billing
                              </button>
                              <button type="button" className="ghost-button small-button" onClick={() => editSupplier(supplier)}>
                                Edit
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <>
                <div className="kpi-grid">
                  <article className="stat-card gold">
                    <span>Total supplier gold owed</span>
                    <strong>{formatGoldWeight(supplierOutstanding)}</strong>
                    <small>Separate supplier advances: {formatGoldWeight(supplierAdvances)}</small>
                  </article>
                  <article className="stat-card">
                    <span>Selected supplier</span>
                    <strong className="supplier-kpi-name">{selectedSupplier?.name ?? 'Choose a supplier'}</strong>
                    <small>{selectedSupplier?.company ?? 'No supplier selected'}</small>
                  </article>
                  <article className="stat-card">
                    <span>Selected balance</span>
                    <strong>{formatSupplierBalance(selectedSupplier?.outstanding ?? 0)}</strong>
                    <small>Balance after all bills and payments</small>
                  </article>
                  <article className="stat-card warning">
                    <span>Recent records</span>
                    <strong>{selectedSupplierTransactions.length}</strong>
                    <small>Bill, payment, and opening entries</small>
                  </article>
                </div>

                <div className="panel-grid supplier-billing-grid">
                  <div className="panel">
                    <h3>Supplier bill & settlement</h3>
                    <div className="customer-field">
                      <label>Supplier</label>
                      <select
                        value={selectedSupplierId}
                        onChange={(event) => setSelectedSupplierId(event.target.value)}
                      >
                        {suppliers.map((supplier) => (
                          <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="customer-field">
                      <label>Transaction</label>
                      <select
                        value={supplierTransactionType}
                        onChange={(event) => setSupplierTransactionType(event.target.value as 'bill' | 'payment')}
                      >
                        <option value="bill">Supplier bill (gold owed increases)</option>
                        <option value="payment">Gold payment (balance decreases)</option>
                      </select>
                    </div>
                    <div className="payment-row">
                      <div className="customer-field">
                        <label>Bill / receipt reference</label>
                        <input
                          value={supplierTransactionReference}
                          onChange={(event) => setSupplierTransactionReference(event.target.value)}
                          placeholder={supplierTransactionType === 'bill' ? 'e.g. INV-2048' : 'e.g. PAY-2048'}
                        />
                      </div>
                      <div className="customer-field">
                        <label>{supplierTransactionType === 'payment' ? 'Pure gold payment (g)' : 'Supplier item weight (g)'}</label>
                        <input
                          type="number"
                          min={0}
                          step={0.001}
                          value={supplierTransactionWeight || ''}
                          onChange={(event) => setSupplierTransactionWeight(Number(event.target.value) || 0)}
                          placeholder="0.000"
                        />
                      </div>
                    </div>
                    {supplierTransactionType === 'bill' && (
                      <div className="customer-field">
                        <label>Supplier goods purity</label>
                        <select
                          value={supplierTransactionPurity}
                          onChange={(event) => setSupplierTransactionPurity(event.target.value)}
                        >
                          <option value="18K">18K</option>
                          <option value="20K">20K</option>
                          <option value="22K">22K</option>
                          <option value="24K">24K</option>
                          <option value="916">916 fineness (22K)</option>
                        </select>
                      </div>
                    )}
                    {supplierTransactionType === 'bill' && (
                      <div className="payment-row">
                        <div className="customer-field">
                          <label>Labour (%)</label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={0.1}
                            value={supplierTransactionLabourRate}
                            onChange={(event) => setSupplierTransactionLabourRate(Number(event.target.value) || 0)}
                          />
                        </div>
                        <div className="customer-field">
                          <label>Other charges / tax (%)</label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={0.1}
                            value={supplierTransactionOtherTaxRate}
                            onChange={(event) => setSupplierTransactionOtherTaxRate(Number(event.target.value) || 0)}
                          />
                        </div>
                      </div>
                    )}
                    <div className="customer-field">
                      <label>Notes</label>
                      <input
                        value={supplierTransactionDescription}
                        onChange={(event) => setSupplierTransactionDescription(event.target.value)}
                        placeholder="Optional transaction details"
                      />
                    </div>
                    {supplierTransactionType === 'bill' && (
                      <div className="totals-box supplier-weight-preview">
                        <div>
                          <span>Actual supplier item weight</span>
                          <strong>{formatGoldWeight(supplierBaseWeight)}</strong>
                        </div>
                        <div>
                          <span>Purity</span>
                          <strong>{formatPurityLabel(supplierTransactionPurity)}</strong>
                        </div>
                        <div>
                          <span>Calculated pure gold</span>
                          <strong>{formatGoldWeight(supplierPureGoldWeight)}</strong>
                        </div>
                        <div>
                          <span>Labour weight</span>
                          <strong>{formatGoldWeight(supplierLabourWeight)}</strong>
                        </div>
                        <div>
                          <span>Other charges / tax weight</span>
                          <strong>{formatGoldWeight(supplierOtherTaxWeight)}</strong>
                        </div>
                        <div className="grand-total">
                          <span>Bill total in gold</span>
                          <strong>{formatGoldWeight(supplierBillableWeight)}</strong>
                        </div>
                        <div>
                          <span>Balance after bill</span>
                          <strong>{formatSupplierBalance(supplierProjectedBalance)}</strong>
                        </div>
                      </div>
                    )}
                    {supplierTransactionType === 'payment' && (
                      <div className="totals-box supplier-weight-preview">
                        <div>
                          <span>Current balance</span>
                          <strong>{formatSupplierBalance(selectedSupplier?.outstanding ?? 0)}</strong>
                        </div>
                        <div>
                          <span>Pure gold payment</span>
                          <strong>{formatGoldWeight(supplierBaseWeight)}</strong>
                        </div>
                        <div className="grand-total">
                          <span>Balance after payment</span>
                          <strong>{formatSupplierBalance(supplierProjectedBalance)}</strong>
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      className="primary-button full-width"
                      onClick={recordSupplierTransaction}
                      disabled={suppliers.length === 0}
                    >
                      {supplierTransactionType === 'bill' ? 'Save supplier bill' : 'Record gold payment'}
                    </button>
                  </div>

                  <div className="panel supplier-table-panel">
                    <h3>Recent transactions</h3>
                    <p className="panel-subtitle">
                      {selectedSupplier?.name ?? 'Select a supplier'} · newest first
                    </p>
                    <TransactionExportActions
                      title={`${selectedSupplier?.name ?? 'Supplier'} transactions`}
                      records={supplierLedgerRows.map((transaction) => ({
                        Date: new Date(transaction.createdAt).toLocaleString(),
                        Supplier: transaction.supplierName,
                        Type: transaction.type,
                        Reference: transaction.reference,
                        Details: transaction.description,
                        'Supplier item weight (g)': transaction.baseWeight,
                        Purity: formatPurityLabel(transaction.purity),
                        'Pure gold weight (g)': transaction.pureGoldWeight,
                        'Labour rate (%)': transaction.labourRate,
                        'Labour weight (g)': transaction.labourWeight,
                        'Other tax rate (%)': transaction.otherTaxRate,
                        'Other tax weight (g)': transaction.otherTaxWeight,
                        'Total gold weight (g)': transaction.totalWeight,
                        'Balance effect (g)': transaction.type === 'payment'
                          ? -transaction.totalWeight
                          : transaction.totalWeight,
                        'Balance after transaction (g)': transaction.balanceAfter,
                      }))}
                    />
                    {selectedSupplierTransactions.length === 0 ? (
                      <p className="empty-state">No supplier transactions recorded yet.</p>
                    ) : (
                      <div className="supplier-ledger-table">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Date</th>
                              <th>Type / reference</th>
                              <th>Details</th>
                              <th>Gold weight</th>
                              <th>Balance effect</th>
                              <th>Balance after</th>
                            </tr>
                          </thead>
                          <tbody>
                            {supplierLedgerRows.map((transaction) => (
                              <tr key={transaction.id}>
                                <td>{new Date(transaction.createdAt).toLocaleString()}</td>
                                <td>
                                  <strong>{transaction.type === 'payment' ? 'Gold payment' : transaction.type === 'opening' ? 'Opening balance' : 'Supplier bill'}</strong>
                                  <small>{transaction.reference}</small>
                                </td>
                                <td>
                                  {transaction.description || '—'}
                                  {transaction.type === 'bill' && (
                                    <small>
                                      Base {formatGoldWeight(transaction.baseWeight)} · Labour {transaction.labourRate}% · Other {transaction.otherTaxRate}% · Charges{' '}
                                      {formatGoldWeight(transaction.labourWeight + transaction.otherTaxWeight)}
                                    </small>
                                  )}
                                  {transaction.type === 'payment' && (
                                    <small>Pure gold payment received by supplier</small>
                                  )}
                                </td>
                                <td>
                                  {transaction.type === 'payment'
                                    ? <>Paid {formatGoldWeight(transaction.totalWeight)}</>
                                    : <>Base {formatGoldWeight(transaction.baseWeight)} @ {formatPurityLabel(transaction.purity)}
                                      <small>Pure gold {formatGoldWeight(transaction.pureGoldWeight)} · charges {formatGoldWeight(transaction.labourWeight + transaction.otherTaxWeight)}</small>
                                    </>}
                                </td>
                                <td className={transaction.type === 'payment' ? 'ledger-credit' : 'ledger-debit'}>
                                  {transaction.type === 'payment' ? '−' : '+'}
                                  {formatGoldWeight(transaction.totalWeight)}
                                </td>
                                <td>{formatSupplierBalance(transaction.balanceAfter)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>
        )}

        {activeModule === 'Customers' && (
          <section className="page-shell">
            <div className="page-header">
              <div>
                <p className="eyebrow">CRM</p>
                <h1>Customers</h1>
              </div>
            </div>

            <nav className="section-tabs" aria-label="Customer sections">
              <button
                type="button"
                className={customerTab === 'directory' ? 'section-tab active' : 'section-tab'}
                onClick={() => setCustomerTab('directory')}
              >
                Customer directory
              </button>
              <button
                type="button"
                className={customerTab === 'billing' ? 'section-tab active' : 'section-tab'}
                onClick={() => setCustomerTab('billing')}
              >
                Credit & clearance
              </button>
            </nav>

            {customerTab === 'directory' ? (
              <div className="panel-grid">
                <div className="panel">
                  <h3>{editingCustomerId ? 'Edit customer' : 'Add customer'}</h3>
                  <div className="customer-field">
                    <label>Customer name</label>
                    <input value={customerForm.name} onChange={(event) => setCustomerForm((current) => ({ ...current, name: event.target.value }))} />
                  </div>
                  <div className="customer-field">
                    <label>Phone</label>
                    <input value={customerForm.phone} onChange={(event) => setCustomerForm((current) => ({ ...current, phone: event.target.value }))} />
                  </div>
                  <div className="customer-field">
                    <label>Email</label>
                    <input value={customerForm.email} onChange={(event) => setCustomerForm((current) => ({ ...current, email: event.target.value }))} />
                  </div>
                  <div className="customer-field">
                    <label>Tier</label>
                    <select value={customerForm.tier} onChange={(event) => setCustomerForm((current) => ({ ...current, tier: event.target.value as Customer['tier'] }))}>
                      {customerTiers.map((tier) => <option key={tier} value={tier}>{tier}</option>)}
                    </select>
                  </div>
                  {!editingCustomerId && (
                    <div className="customer-field">
                      <label>Amount paid in advance (₹)</label>
                      <input
                        type="number"
                        min={0}
                        step={0.01}
                        value={customerForm.advanceAmount}
                        onChange={(event) => setCustomerForm((current) => ({ ...current, advanceAmount: event.target.value }))}
                        placeholder="0.00"
                      />
                    </div>
                  )}
                  <div className="payment-row">
                    <button type="button" className="primary-button" onClick={saveCustomer}>
                      {editingCustomerId ? 'Update customer' : 'Save customer'}
                    </button>
                    {editingCustomerId && (
                      <button type="button" className="ghost-button" onClick={resetCustomerForm}>
                        Cancel
                      </button>
                    )}
                  </div>
                </div>

                <div className="panel customer-table-panel">
                  <h3>Customer directory</h3>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Customer</th>
                        <th>Tier</th>
                        <th>Phone</th>
                        <th>Due / Advance</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {customers.length === 0 ? (
                        <tr><td colSpan={5} className="empty-state">No customers yet. Add your first customer to begin.</td></tr>
                      ) : customers.map((customer) => (
                        <tr key={customer.id}>
                          <td>
                            <div>
                              <strong>{customer.name}</strong>
                              <small>{customer.email}</small>
                            </div>
                          </td>
                          <td>{customer.tier}</td>
                          <td>{customer.phone}</td>
                          <td className={customer.creditBalance > 0 ? 'ledger-debit' : 'ledger-credit'}>
                            {customer.creditBalance < 0
                              ? `Advance ${formatCurrency(-customer.creditBalance)}`
                              : `Due ${formatCurrency(customer.creditBalance)}`}
                          </td>
                          <td>
                            <div className="customer-actions">
                              <button
                                type="button"
                                className="ghost-button small-button"
                                onClick={() => {
                                  setSelectedCustomerId(customer.id)
                                  setCustomerTab('billing')
                                  setCustomerTransactionType(
                                    customer.creditBalance > 0 ? 'payment' : 'bill',
                                  )
                                }}
                              >
                                Billing
                              </button>
                              <button type="button" className="ghost-button small-button" onClick={() => editCustomer(customer)}>
                                Edit
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <>
                <div className="kpi-grid">
                  <article className="stat-card gold">
                    <span>Total customer credit due</span>
                    <strong>{formatCurrency(customerReceivables)}</strong>
                    <small>Outstanding balances across {customers.length} customers</small>
                  </article>
                  <article className="stat-card">
                    <span>Customer advances</span>
                    <strong>{formatCurrency(customerAdvances)}</strong>
                    <small>Advance balances available to apply to bills</small>
                  </article>
                  <article className="stat-card">
                    <span>Selected customer</span>
                    <strong className="supplier-kpi-name">{selectedCustomer?.name ?? 'Choose a customer'}</strong>
                    <small>{selectedCustomer?.phone ?? 'No customer selected'}</small>
                  </article>
                  <article className="stat-card warning">
                    <span>{(selectedCustomer?.creditBalance ?? 0) < 0 ? 'Available advance' : 'Amount outstanding'}</span>
                    <strong>{formatCurrency(Math.abs(selectedCustomer?.creditBalance ?? 0))}</strong>
                    <small>{(selectedCustomer?.creditBalance ?? 0) < 0 ? 'Applied automatically to credit bills' : 'Outstanding customer credit'}</small>
                  </article>
                  <article className="stat-card">
                    <span>Account records</span>
                    <strong>{selectedCustomerTransactions.length}</strong>
                    <small>Credit bills, payments, and advances</small>
                  </article>
                </div>

                <div className="panel-grid customer-billing-grid">
                  <div className="panel">
                    <h3>Credit billing & clearance</h3>
                    <div className="customer-field">
                      <label>Customer</label>
                      <select
                        value={selectedCustomerId}
                        onChange={(event) => setSelectedCustomerId(event.target.value)}
                      >
                        {customers.map((customer) => (
                          <option key={customer.id} value={customer.id}>{customer.name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="customer-field">
                      <label>Transaction</label>
                      <select
                        value={customerTransactionType}
                        onChange={(event) => setCustomerTransactionType(event.target.value as 'bill' | 'payment' | 'advance')}
                      >
                        <option value="bill">Credit bill (amount due increases)</option>
                        <option value="payment">Payment received (clears due, excess becomes advance)</option>
                        <option value="advance">Advance received</option>
                      </select>
                    </div>
                    <div className="payment-row">
                      <div className="customer-field">
                        <label>Bill / receipt reference</label>
                        <input
                          value={customerTransactionReference}
                          onChange={(event) => setCustomerTransactionReference(event.target.value)}
                          placeholder={customerTransactionType === 'bill' ? 'e.g. INV-2048' : customerTransactionType === 'advance' ? 'e.g. ADV-2048' : 'e.g. PAY-2048'}
                        />
                      </div>
                      <div className="customer-field">
                        <label>{customerTransactionType === 'bill' ? 'Credit amount' : customerTransactionType === 'advance' ? 'Advance received' : 'Payment received'}</label>
                        <input
                          type="number"
                          min={0}
                          step={0.01}
                          value={customerTransactionAmount || ''}
                          onChange={(event) => setCustomerTransactionAmount(Number(event.target.value) || 0)}
                          placeholder="0.00"
                        />
                      </div>
                    </div>
                    <div className="customer-field">
                      <label>Notes</label>
                      <input
                        value={customerTransactionDescription}
                        onChange={(event) => setCustomerTransactionDescription(event.target.value)}
                        placeholder="Optional transaction details"
                      />
                    </div>
                    <div className="totals-box supplier-weight-preview">
                      <div>
                        <span>Current due / advance</span>
                        <strong>{(selectedCustomer?.creditBalance ?? 0) < 0
                          ? `Advance ${formatCurrency(-(selectedCustomer?.creditBalance ?? 0))}`
                          : `Due ${formatCurrency(selectedCustomer?.creditBalance ?? 0)}`}</strong>
                      </div>
                      <div className="grand-total">
                        <span>
                          {customerTransactionType === 'bill' ? 'Balance after bill' : 'Balance after receipt'}
                        </span>
                        <strong>
                          {(() => {
                            const balance = (selectedCustomer?.creditBalance ?? 0) +
                              (customerTransactionType === 'bill' ? customerTransactionAmount : -customerTransactionAmount)
                            return balance < 0
                              ? `Advance ${formatCurrency(-balance)}`
                              : `Due ${formatCurrency(balance)}`
                          })()}
                        </strong>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="primary-button full-width"
                      onClick={recordCustomerTransaction}
                      disabled={customers.length === 0}
                    >
                      {customerTransactionType === 'bill' ? 'Record credit bill' : customerTransactionType === 'advance' ? 'Record advance' : 'Record payment'}
                    </button>
                  </div>

                  <div className="panel customer-table-panel">
                    <h3>Recent account history</h3>
                    <p className="panel-subtitle">
                      {selectedCustomer?.name ?? 'Select a customer'} · newest first
                    </p>
                    <TransactionExportActions
                      title={`${selectedCustomer?.name ?? 'Customer'} account transactions`}
                      records={customerLedgerRows.map((transaction) => ({
                        Date: new Date(transaction.createdAt).toLocaleString(),
                        Customer: transaction.customerName,
                        Type: transaction.type,
                        Reference: transaction.reference,
                        Notes: transaction.description,
                        Amount: transaction.amount,
                        'Account effect': transaction.type === 'bill'
                          ? transaction.amount
                          : -transaction.amount,
                        'Balance after transaction': transaction.balanceAfter < 0
                          ? `Advance ${formatCurrency(-transaction.balanceAfter)}`
                          : `Due ${formatCurrency(transaction.balanceAfter)}`,
                      }))}
                    />
                    {selectedCustomerTransactions.length === 0 ? (
                      <p className="empty-state">No credit bills, payments, or advances recorded yet.</p>
                    ) : (
                      <div className="customer-ledger-table">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Date</th>
                              <th>Transaction / reference</th>
                              <th>Notes</th>
                              <th>Amount</th>
                              <th>Account effect</th>
                              <th>Balance after</th>
                            </tr>
                          </thead>
                          <tbody>
                            {customerLedgerRows.map((transaction) => (
                              <tr key={transaction.id}>
                                <td>{new Date(transaction.createdAt).toLocaleString()}</td>
                                <td>
                                  <strong>
                                    {transaction.type === 'payment'
                                      ? 'Payment clearance'
                                      : transaction.type === 'advance'
                                        ? 'Advance received'
                                      : transaction.type === 'opening'
                                        ? 'Opening balance'
                                        : 'Credit bill'}
                                  </strong>
                                  <small>{transaction.reference}</small>
                                </td>
                                <td>{transaction.description || '—'}</td>
                                <td>{formatCurrency(transaction.amount)}</td>
                                <td className={transaction.type === 'bill' ? 'ledger-debit' : 'ledger-credit'}>
                                  {transaction.type === 'bill' ? '+' : '−'}
                                  {formatCurrency(transaction.amount)}
                                </td>
                                <td>{transaction.balanceAfter < 0
                                  ? `Advance ${formatCurrency(-transaction.balanceAfter)}`
                                  : `Due ${formatCurrency(transaction.balanceAfter)}`}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>
        )}

        {activeModule === 'Orders & Repairs' && <OrdersRepairs customers={customers} onOpenCustomers={() => setActiveModule('Customers')} />}
        {activeModule === 'Karigars' && <Karigars />}
        {activeModule === 'Savings Schemes' && <SavingsSchemes customers={customers} onOpenCustomers={() => setActiveModule('Customers')} onCustomerLedgerChanged={async () => {
          const [customerResponse, transactionResponse] = await Promise.all([
            fetch('/api/customers'), fetch('/api/customer-transactions'),
          ])
          if (!customerResponse.ok || !transactionResponse.ok) throw new Error('Scheme redeemed. Refresh the app to update the customer ledger display.')
          const customerPayload = await customerResponse.json() as { customers: Customer[] }
          const transactionPayload = await transactionResponse.json() as { transactions: CustomerTransaction[] }
          setCustomers(customerPayload.customers)
          setCustomerTransactions(transactionPayload.transactions)
        }} />}
        {activeModule === 'Stock Ageing' && <StockAgeing />}

        {activeModule === 'Reports' && (
          <section className="page-shell">
            <div className="page-header">
              <div>
                <p className="eyebrow">Performance</p>
                <h1>Reports & insights</h1>
              </div>
            </div>

            <div className="kpi-grid">
              <article className="stat-card gold">
                <span>Purchases</span>
                <strong>{formatCurrency(totalPurchaseValue)}</strong>
                <small>{purchases.length} entries</small>
              </article>
              <article className="stat-card">
                <span>Sales</span>
                <strong>{formatCurrency(totalSales)}</strong>
                <small>{invoices.length} invoices</small>
              </article>
              <article className="stat-card">
                <span>Supplier gold owed</span>
                <strong>{formatGoldWeight(supplierOutstanding)}</strong>
                <small>{suppliers.length} vendors</small>
              </article>
              <article className="stat-card warning">
                <span>Customer value</span>
                <strong>{formatCurrency(customerReceivables)}</strong>
                <small>{customers.length} accounts</small>
              </article>
            </div>

            <div className="panel-grid">
              <div className="panel">
                <h3>Purchase summary</h3>
                <ul className="metrics-list">
                  <li>
                    <span>Stock intake</span>
                    <strong>{formatCurrency(totalPurchaseValue)}</strong>
                  </li>
                  <li>
                    <span>Average bill</span>
                    <strong>{purchases.length ? formatCurrency(totalPurchaseValue / purchases.length) : formatCurrency(0)}</strong>
                  </li>
                  <li>
                    <span>Gold balance</span>
                    <strong>{formatGoldWeight(supplierOutstanding)}</strong>
                  </li>
                </ul>
              </div>

              <div className="panel">
                <h3>Sales summary</h3>
                <ul className="metrics-list">
                  <li>
                    <span>Gross billings</span>
                    <strong>{formatCurrency(totalSales)}</strong>
                  </li>
                  <li>
                    <span>Average invoice</span>
                    <strong>{invoices.length ? formatCurrency(totalSales / invoices.length) : formatCurrency(0)}</strong>
                  </li>
                  <li>
                    <span>Customer ledger</span>
                    <strong>{formatCurrency(customerReceivables)}</strong>
                  </li>
                </ul>
              </div>
            </div>
          </section>
        )}
      </main>
      {webSession && workspaceModalOpen && (
        <WorkspaceModal
          currentUser={webSession.user}
          workspace={webSession.workspace}
          onClose={() => setWorkspaceModalOpen(false)}
          onWorkspaceUpdated={(workspace) => onWorkspaceUpdated?.(workspace)}
        />
      )}
      {!webSession && desktopSyncModalOpen && (
        <DesktopSyncModal
          initialStatus={desktopSyncStatus}
          onStatusChange={setDesktopSyncStatus}
          onClose={() => setDesktopSyncModalOpen(false)}
        />
      )}
    </div>
  )
}

export default App



