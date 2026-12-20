import { useEffect, useState, type FormEvent } from 'react'
import { erpRequest } from './erp-api'
import './AuthGate.css'

export type DesktopSyncStatus = {
  connected: boolean
  state: 'disconnected' | 'connected' | 'syncing' | 'offline' | 'auth_error'
  serverUrl: string | null
  email: string | null
  userName: string | null
  workspaceId: string | null
  workspaceName: string | null
  autoSync: boolean
  lastSyncedAt: string | null
  lastError: string | null
  lastStats: {
    inserted: number
    updated: number
    skipped: number
    conflicts: number
  } | null
}

type DesktopSyncModalProps = {
  initialStatus: DesktopSyncStatus
  onStatusChange: (status: DesktopSyncStatus) => void
  onClose: () => void
}

const STATE_LABELS: Record<DesktopSyncStatus['state'], string> = {
  disconnected: 'Local only',
  connected: 'Live · Synced',
  syncing: 'Syncing...',
  offline: 'Offline (will retry)',
  auth_error: 'Sign in required',
}

export function DesktopSyncModal({ initialStatus, onStatusChange, onClose }: DesktopSyncModalProps) {
  const [status, setStatus] = useState<DesktopSyncStatus>(initialStatus)
  const [serverUrl, setServerUrl] = useState(initialStatus.serverUrl ?? 'https://app.tijori-erp.com')
  const [email, setEmail] = useState(initialStatus.email ?? '')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    erpRequest<DesktopSyncStatus & { ok: boolean }>('/api/desktop-sync/status')
      .then((next) => {
        if (!active) return
        setStatus(next)
        onStatusChange(next)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [onStatusChange])

  const applyStatus = (next: DesktopSyncStatus) => {
    setStatus(next)
    onStatusChange(next)
  }

  const handleConnect = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await erpRequest<DesktopSyncStatus & { ok: boolean }>('/api/desktop-sync/connect', {
        method: 'POST',
        body: JSON.stringify({
          serverUrl,
          mode: 'login',
          email,
          password,
          autoSync: true,
        }),
      })
      applyStatus(next)
      setPassword('')
      setNotice('Connected! Your desktop data and web app are now synced live.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to the web server.')
    } finally {
      setBusy(false)
    }
  }

  const handleSyncNow = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await erpRequest<DesktopSyncStatus & { ok: boolean }>('/api/desktop-sync/now', {
        method: 'POST',
      })
      applyStatus(next)
      if (next.lastError) {
        setError(next.lastError)
      } else {
        setNotice('Sync completed successfully.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed.')
    } finally {
      setBusy(false)
    }
  }

  const handleToggleAutoSync = async (enabled: boolean) => {
    setBusy(true)
    setError('')
    try {
      const next = await erpRequest<DesktopSyncStatus & { ok: boolean }>('/api/desktop-sync/auto-sync', {
        method: 'PATCH',
        body: JSON.stringify({ autoSync: enabled }),
      })
      applyStatus(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update auto-sync setting.')
    } finally {
      setBusy(false)
    }
  }

  const handleDisconnect = async () => {
    if (!window.confirm('Disconnect Cloud Sync? Your local desktop data will remain safe on this computer.')) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await erpRequest<DesktopSyncStatus & { ok: boolean }>('/api/desktop-sync/disconnect', {
        method: 'POST',
      })
      applyStatus(next)
      setNotice('Disconnected. Tijori is now running in local-only mode.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect.')
    } finally {
      setBusy(false)
    }
  }

  const showConnectForm = !status.connected || status.state === 'auth_error'

  return (
    <div className="workspace-modal-backdrop" role="dialog" aria-modal="true" aria-label="Cloud Sync settings">
      <div className="workspace-modal" style={{ maxWidth: 560 }}>
        <div className="workspace-modal-header">
          <div>
            <div className="eyebrow">Desktop ↔ Web Live Sync</div>
            <h2>Cloud Sync</h2>
          </div>
          <button type="button" className="workspace-button-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="workspace-modal-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <strong>Status: </strong>
              <span className={status.state === 'connected' ? 'status-badge ok' : 'status-badge low'}>
                {STATE_LABELS[status.state]}
              </span>
            </div>
            {status.lastSyncedAt && (
              <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                Last synced {new Date(status.lastSyncedAt).toLocaleTimeString('en-IN')}
              </span>
            )}
          </div>
          {status.connected && status.workspaceName && (
            <p>
              Connected to <strong>{status.workspaceName}</strong> at <code>{status.serverUrl}</code> ({status.email})
            </p>
          )}
          {status.lastStats && status.connected && (
            <p>
              Last exchange: {status.lastStats.inserted} added, {status.lastStats.updated} updated
              {status.lastStats.conflicts > 0 ? `, ${status.lastStats.conflicts} skipped due to conflicts` : ''}.
            </p>
          )}
          {!status.connected && (
            <p>
              Connect this Microsoft Store / desktop app to your hosted Tijori web server so every sale, product, stock transfer, customer, and workshop update syncs live in both directions.
            </p>
          )}
        </div>

        {error && <div className="auth-error">{error}</div>}
        {status.lastError && !error && <div className="auth-error">{status.lastError}</div>}
        {notice && <div className="auth-success">{notice}</div>}

        {status.connected && status.state !== 'auth_error' && (
          <div className="workspace-modal-section">
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: '0.9rem' }}>
              <input
                type="checkbox"
                checked={status.autoSync}
                disabled={busy}
                onChange={(event) => void handleToggleAutoSync(event.target.checked)}
              />
              <span>Automatically sync live whenever data changes on desktop or web</span>
            </label>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="workspace-button-primary" disabled={busy} onClick={() => void handleSyncNow()}>
                {busy || status.state === 'syncing' ? 'Syncing...' : 'Sync now'}
              </button>
              <button type="button" className="workspace-button-secondary" disabled={busy} onClick={() => void handleDisconnect()}>
                Disconnect
              </button>
            </div>
          </div>
        )}

        {showConnectForm && (
          <form className="workspace-modal-section" onSubmit={handleConnect}>
            <h3>Sign in to your verified Tijori account</h3>
            <p style={{ margin: 0, fontSize: '0.84rem', color: '#94a3b8' }}>
              Need a new account? Visit your Tijori web server URL in a browser and choose <strong>Try a Demo</strong> so our team can verify and activate your shop.
            </p>

            <label className="auth-field">
              Tijori web server URL
              <input
                type="url"
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder="https://app.tijori-erp.com"
                required
              />
            </label>

            <div className="workspace-team-grid">
              <label className="auth-field">
                Email address
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@yourshop.com"
                  required
                />
              </label>
              <label className="auth-field">
                Password
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Your password"
                  required
                />
              </label>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="submit" className="workspace-button-primary" disabled={busy}>
                {busy ? 'Connecting...' : 'Connect & sync now'}
              </button>
              {status.connected && (
                <button type="button" className="workspace-button-secondary" disabled={busy} onClick={() => void handleDisconnect()}>
                  Disconnect
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
