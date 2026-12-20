import { useCallback, useEffect, useState, type FormEvent } from 'react'
import App from '../App.tsx'
import { erpRequest } from './erp-api'
import type { AuthUserInfo, WorkspaceInfo } from './WorkspaceModal'
import { DevAdminPortal, type DevAdminInfo, type PortalSettings } from './DevAdminPortal'
import './AuthGate.css'

export type WebAuthSession = {
  mode: 'desktop' | 'web'
  authenticated: boolean
  allowRegistration: boolean
  isFirstRun: boolean
  devAdminSetupRequired: boolean
  portalSettings: PortalSettings
  user: AuthUserInfo | null
  workspace: WorkspaceInfo | null
}

type AuthResponse = {
  ok: boolean
  mode: 'desktop' | 'web'
  authenticated: boolean
  allowRegistration?: boolean
  isFirstRun?: boolean
  devAdminSetupRequired?: boolean
  portalSettings?: PortalSettings
  user: AuthUserInfo | null
  workspace: WorkspaceInfo | null
}

type DevMeResponse = {
  ok: boolean
  authenticated: boolean
  setupRequired: boolean
  admin: DevAdminInfo | null
}

type LoginTab = 'demo' | 'login' | 'dev'

const DEFAULT_SETTINGS: PortalSettings = {
  contactEmail: '',
  contactPhone: '',
  contactWhatsApp: '',
  demoNote:
    'Request a live demo below. After verification, our team will create your active Tijori account with your email, phone number, and requested password.',
}

export function AuthGate() {
  const [session, setSession] = useState<WebAuthSession | null>(null)
  const [devAdmin, setDevAdmin] = useState<DevAdminInfo | null>(null)
  const [devSetupRequired, setDevSetupRequired] = useState(false)
  const [bootError, setBootError] = useState('')
  const [activeTab, setActiveTab] = useState<LoginTab>('login')
  const [showPassword, setShowPassword] = useState(false)

  // Shared login inputs
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  // Demo request inputs
  const [demoShopName, setDemoShopName] = useState('')
  const [demoFullName, setDemoFullName] = useState('')
  const [demoEmail, setDemoEmail] = useState('')
  const [demoPhone, setDemoPhone] = useState('')
  const [demoMessage, setDemoMessage] = useState('')
  const [demoSuccess, setDemoSuccess] = useState('')

  // First-run dev admin setup inputs
  const [devName, setDevName] = useState('')
  const [devPhone, setDevPhone] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')

  const refreshAllSessions = useCallback(async () => {
    setBootError('')
    try {
      const data = await erpRequest<AuthResponse>('/api/auth/me')
      const next: WebAuthSession = {
        mode: data.mode,
        authenticated: data.authenticated,
        allowRegistration: Boolean(data.allowRegistration),
        isFirstRun: Boolean(data.isFirstRun),
        devAdminSetupRequired: Boolean(data.devAdminSetupRequired),
        portalSettings: data.portalSettings ?? DEFAULT_SETTINGS,
        user: data.user,
        workspace: data.workspace,
      }
      setSession(next)
      setDevSetupRequired(next.devAdminSetupRequired)

      if (next.mode === 'web') {
        const dev = await erpRequest<DevMeResponse>('/api/dev-admin/me').catch(() => null)
        if (dev) {
          setDevAdmin(dev.authenticated ? dev.admin : null)
          setDevSetupRequired(dev.setupRequired)
        }
      }
    } catch (error) {
      setBootError(error instanceof Error ? error.message : 'Unable to reach the Tijori server.')
    }
  }, [])

  useEffect(() => {
    let active = true
    erpRequest<AuthResponse>('/api/auth/me')
      .then(async (data) => {
        if (!active) return
        const next: WebAuthSession = {
          mode: data.mode,
          authenticated: data.authenticated,
          allowRegistration: Boolean(data.allowRegistration),
          isFirstRun: Boolean(data.isFirstRun),
          devAdminSetupRequired: Boolean(data.devAdminSetupRequired),
          portalSettings: data.portalSettings ?? DEFAULT_SETTINGS,
          user: data.user,
          workspace: data.workspace,
        }
        setSession(next)
        setDevSetupRequired(next.devAdminSetupRequired)
        if (next.mode === 'web') {
          const dev = await erpRequest<DevMeResponse>('/api/dev-admin/me').catch(() => null)
          if (!active || !dev) return
          setDevAdmin(dev.authenticated ? dev.admin : null)
          setDevSetupRequired(dev.setupRequired)
        }
      })
      .catch((error) => {
        if (!active) return
        setBootError(error instanceof Error ? error.message : 'Unable to reach the Tijori server.')
      })
    return () => {
      active = false
    }
  }, [])

  const handleCustomerLogin = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setFormError('')
    try {
      const data = await erpRequest<AuthResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      setSession((prev) => ({
        mode: 'web',
        authenticated: true,
        allowRegistration: prev?.allowRegistration ?? false,
        isFirstRun: false,
        devAdminSetupRequired: devSetupRequired,
        portalSettings: prev?.portalSettings ?? DEFAULT_SETTINGS,
        user: data.user,
        workspace: data.workspace,
      }))
      setPassword('')
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to sign in. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDemoSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setFormError('')
    setDemoSuccess('')
    try {
      const data = await erpRequest<{ ok: boolean; message: string }>('/api/auth/demo-request', {
        method: 'POST',
        body: JSON.stringify({
          workspaceName: demoShopName,
          fullName: demoFullName,
          email: demoEmail,
          phone: demoPhone,
          message: demoMessage,
        }),
      })
      setDemoSuccess(data.message)
      setDemoShopName('')
      setDemoFullName('')
      setDemoEmail('')
      setDemoPhone('')
      setDemoMessage('')
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to send demo request.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDevSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setFormError('')
    try {
      const endpoint = devSetupRequired ? '/api/dev-admin/setup' : '/api/dev-admin/login'
      const payload = devSetupRequired
        ? { name: devName, email, phone: devPhone, password }
        : { email, password }
      const data = await erpRequest<{ ok: boolean; admin: DevAdminInfo }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      setDevAdmin(data.admin)
      setDevSetupRequired(false)
      setPassword('')
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to sign in to Developer Admin.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleCustomerLogout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' })
    } finally {
      await refreshAllSessions()
    }
  }, [refreshAllSessions])

  const handleDevLogout = useCallback(async () => {
    try {
      await fetch('/api/dev-admin/logout', { method: 'POST' })
    } finally {
      setDevAdmin(null)
      setActiveTab('login')
      await refreshAllSessions()
    }
  }, [refreshAllSessions])

  const handleWorkspaceUpdated = useCallback((workspace: WorkspaceInfo) => {
    setSession((prev) => (prev ? { ...prev, workspace } : prev))
  }, [])

  const handleSettingsUpdated = useCallback((portalSettings: PortalSettings) => {
    setSession((prev) => (prev ? { ...prev, portalSettings } : prev))
  }, [])

  if (bootError) {
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <div className="auth-brand">
            <img src="/tijori-brand.png" alt="Tijori Jewellery ERP" />
            <h1>Tijori Jewellery ERP</h1>
            <p>Unable to connect to the server.</p>
          </div>
          <div className="auth-error">{bootError}</div>
          <button type="button" className="auth-submit" style={{ marginTop: 14 }} onClick={() => void refreshAllSessions()}>
            Retry connection
          </button>
        </div>
      </div>
    )
  }

  if (!session) {
    return (
      <div className="auth-screen" role="status" aria-label="Loading Tijori Jewellery ERP">
        <div className="auth-brand">
          <img src="/tijori-brand.png" alt="Tijori Jewellery ERP" />
          <div className="auth-loading-spinner" />
          <p>Connecting to Tijori workspace...</p>
        </div>
      </div>
    )
  }

  if (session.mode === 'desktop') {
    return <App />
  }

  // If signed in as Developer Admin (and not actively viewing a customer ERP session), show Dev Admin Console.
  if (devAdmin && !session.authenticated) {
    return (
      <DevAdminPortal
        admin={devAdmin}
        onLogout={handleDevLogout}
        onSettingsUpdated={handleSettingsUpdated}
      />
    )
  }

  if (!session.authenticated || !session.user || !session.workspace) {
    const settings = session.portalSettings
    const whatsappDigits = settings.contactWhatsApp.replace(/[^\d]/g, '')
    const hasContactLinks = Boolean(settings.contactEmail || settings.contactPhone || whatsappDigits)

    return (
      <div className="auth-screen">
        <div className="auth-card auth-card-wide">
          <div className="auth-brand">
            <img src="/tijori-brand.png" alt="Tijori Jewellery ERP" />
            <h1>Tijori Jewellery ERP</h1>
            <p>
              {activeTab === 'demo'
                ? 'New to Tijori? Request a demo and our team will verify and activate your account.'
                : activeTab === 'dev'
                  ? (devSetupRequired
                      ? 'First-time setup: create the primary Developer Admin account.'
                      : 'Developer & staff portal for verifying users and creating active accounts.')
                  : 'Sign in with your verified Tijori account from any browser.'}
            </p>
          </div>

          <div className="auth-tabs auth-tabs-three" role="tablist" aria-label="Access options">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'demo'}
              className={activeTab === 'demo' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => {
                setActiveTab('demo')
                setFormError('')
                setDemoSuccess('')
              }}
            >
              Try a Demo
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'login'}
              className={activeTab === 'login' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => {
                setActiveTab('login')
                setFormError('')
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'dev'}
              className={activeTab === 'dev' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => {
                setActiveTab('dev')
                setFormError('')
              }}
            >
              Dev Admin
            </button>
          </div>

          {activeTab === 'demo' && (
            <form className="auth-form" onSubmit={handleDemoSubmit}>
              <div className="auth-demo-banner">
                <p>{settings.demoNote}</p>
                {hasContactLinks && (
                  <div className="auth-contact-pills">
                    {settings.contactPhone && (
                      <a href={`tel:${settings.contactPhone.replace(/\s+/g, '')}`}>Call {settings.contactPhone}</a>
                    )}
                    {whatsappDigits && (
                      <a
                        href={`https://wa.me/${whatsappDigits}?text=${encodeURIComponent('Hi, I would like to try a demo of Tijori Jewellery ERP.')}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        WhatsApp Us
                      </a>
                    )}
                    {settings.contactEmail && (
                      <a href={`mailto:${settings.contactEmail}?subject=${encodeURIComponent('Tijori ERP Demo Request')}`}>
                        {settings.contactEmail}
                      </a>
                    )}
                  </div>
                )}
              </div>

              <div className="auth-grid-two">
                <label className="auth-field">
                  Shop / business name
                  <input
                    value={demoShopName}
                    onChange={(event) => setDemoShopName(event.target.value)}
                    placeholder="e.g. Shree Laxmi Jewellers"
                    required
                    minLength={2}
                    autoFocus
                  />
                </label>
                <label className="auth-field">
                  Your full name
                  <input
                    value={demoFullName}
                    onChange={(event) => setDemoFullName(event.target.value)}
                    placeholder="e.g. Rajesh Verma"
                    required
                    minLength={2}
                  />
                </label>
              </div>

              <div className="auth-grid-two">
                <label className="auth-field">
                  Email address
                  <input
                    type="email"
                    value={demoEmail}
                    onChange={(event) => setDemoEmail(event.target.value)}
                    placeholder="you@yourshop.com"
                    required
                  />
                </label>
                <label className="auth-field">
                  Phone number
                  <input
                    type="tel"
                    value={demoPhone}
                    onChange={(event) => setDemoPhone(event.target.value)}
                    placeholder="+91 98765 43210"
                    required
                    minLength={7}
                  />
                </label>
              </div>

              <label className="auth-field">
                Message / city (optional)
                <input
                  value={demoMessage}
                  onChange={(event) => setDemoMessage(event.target.value)}
                  placeholder="Preferred time for demo or any questions"
                  maxLength={1000}
                />
              </label>

              {formError && <div className="auth-error">{formError}</div>}
              {demoSuccess && <div className="auth-success">{demoSuccess}</div>}

              <button type="submit" className="auth-submit" disabled={submitting}>
                {submitting ? 'Sending request...' : 'Request Demo & Account Access'}
              </button>

              <p className="auth-note">
                Already verified by our team?{' '}
                <button
                  type="button"
                  className="auth-link-button"
                  onClick={() => {
                    setActiveTab('login')
                    setFormError('')
                  }}
                >
                  Sign in here
                </button>
              </p>
            </form>
          )}

          {activeTab === 'login' && (
            <form className="auth-form" onSubmit={handleCustomerLogin}>
              <label className="auth-field">
                Email address
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@yourshop.com"
                  required
                  autoComplete="email"
                  autoFocus
                />
              </label>

              <label className="auth-field">
                Password
                <div className="auth-password-wrap">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="Enter your password"
                    required
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    className="auth-password-toggle"
                    onClick={() => setShowPassword((prev) => !prev)}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </label>

              {formError && <div className="auth-error">{formError}</div>}

              <button type="submit" className="auth-submit" disabled={submitting}>
                {submitting ? 'Signing in...' : 'Sign in to Tijori'}
              </button>

              <p className="auth-note">
                New user?{' '}
                <button
                  type="button"
                  className="auth-link-button"
                  onClick={() => {
                    setActiveTab('demo')
                    setFormError('')
                  }}
                >
                  Try a Demo
                </button>{' '}
                to request your verified shop account.
              </p>
            </form>
          )}

          {activeTab === 'dev' && (
            <form className="auth-form" onSubmit={handleDevSubmit}>
              {devSetupRequired && (
                <div className="auth-grid-two">
                  <label className="auth-field">
                    Developer owner name
                    <input
                      value={devName}
                      onChange={(event) => setDevName(event.target.value)}
                      placeholder="Your full name"
                      required
                      minLength={2}
                      autoFocus
                    />
                  </label>
                  <label className="auth-field">
                    Phone number (optional)
                    <input
                      type="tel"
                      value={devPhone}
                      onChange={(event) => setDevPhone(event.target.value)}
                      placeholder="+91 98765 43210"
                    />
                  </label>
                </div>
              )}

              <label className="auth-field">
                Developer email
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="admin@yourdomain.com"
                  required
                  autoComplete="email"
                  autoFocus={!devSetupRequired}
                />
              </label>

              <label className="auth-field">
                Password
                <div className="auth-password-wrap">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={devSetupRequired ? 'At least 8 characters' : 'Enter developer password'}
                    required
                    minLength={devSetupRequired ? 8 : 1}
                    autoComplete={devSetupRequired ? 'new-password' : 'current-password'}
                  />
                  <button
                    type="button"
                    className="auth-password-toggle"
                    onClick={() => setShowPassword((prev) => !prev)}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </label>

              {formError && <div className="auth-error">{formError}</div>}

              <button type="submit" className="auth-submit" disabled={submitting}>
                {submitting
                  ? (devSetupRequired ? 'Setting up admin...' : 'Signing in...')
                  : (devSetupRequired ? 'Create Developer Admin' : 'Sign in to Dev Admin')}
              </button>

              <p className="auth-note">
                {devSetupRequired
                  ? 'This one-time setup locks permanently once the primary developer account is created.'
                  : 'Authorized developers & staff only. Manage demo requests and active user accounts.'}
              </p>
            </form>
          )}

          <footer className="auth-footer">
            <a href="/privacy-policy.html" target="_blank" rel="noreferrer">Privacy Policy</a>
            <span>·</span>
            <a href="/terms-of-service.html" target="_blank" rel="noreferrer">Terms of Service</a>
          </footer>
        </div>
      </div>
    )
  }

  return (
    <App
      key={session.workspace.id}
      webSession={{
        user: session.user,
        workspace: session.workspace,
      }}
      onLogout={handleCustomerLogout}
      onWorkspaceUpdated={handleWorkspaceUpdated}
    />
  )
}
