import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { erpRequest } from './erp-api'
import './AuthGate.css'

export type DevAdminInfo = {
  id: string
  name: string
  email: string
  phone: string
  role: 'dev_owner' | 'dev_staff'
  active: boolean
  createdAt: string
}

export type PortalSettings = {
  contactEmail: string
  contactPhone: string
  contactWhatsApp: string
  demoNote: string
}

type WorkspaceSummary = {
  id: string
  name: string
  slug: string
  createdAt: string
  userCount: number
  activeUserCount: number
}

type CustomerUserRow = {
  id: string
  workspaceId: string
  workspaceName: string
  workspaceSlug: string
  name: string
  email: string
  phone: string
  role: 'owner' | 'admin' | 'staff'
  active: boolean
  createdAt: string
}

type DemoRequestRow = {
  id: string
  workspaceName: string
  fullName: string
  email: string
  phone: string
  message: string
  status: 'new' | 'contacted' | 'approved' | 'dismissed'
  notes: string
  createdWorkspaceId: string | null
  createdUserId: string | null
  createdAt: string
  updatedAt: string
}

type OverviewResponse = {
  ok: boolean
  stats: {
    totalWorkspaces: number
    totalUsers: number
    activeUsers: number
    pendingDemoRequests: number
  }
  workspaces: WorkspaceSummary[]
  users: CustomerUserRow[]
  demoRequests: DemoRequestRow[]
  devAdmins: DevAdminInfo[]
  settings: PortalSettings
}

type DevAdminPortalProps = {
  admin: DevAdminInfo
  onLogout: () => Promise<void> | void
  onSettingsUpdated: (settings: PortalSettings) => void
}

export function DevAdminPortal({ admin, onLogout, onSettingsUpdated }: DevAdminPortalProps) {
  const [tab, setTab] = useState<'accounts' | 'demos' | 'staff' | 'settings'>('accounts')
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')

  // Create customer account form
  const [accountMode, setAccountMode] = useState<'new_workspace' | 'existing_workspace'>('new_workspace')
  const [workspaceName, setWorkspaceName] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const [userName, setUserName] = useState('')
  const [userEmail, setUserEmail] = useState('')
  const [userPhone, setUserPhone] = useState('')
  const [userPassword, setUserPassword] = useState('')
  const [userRole, setUserRole] = useState<'owner' | 'admin' | 'staff'>('owner')
  const [linkedDemoId, setLinkedDemoId] = useState<string | null>(null)
  const [creatingAccount, setCreatingAccount] = useState(false)

  // Dev staff form
  const [staffName, setStaffName] = useState('')
  const [staffEmail, setStaffEmail] = useState('')
  const [staffPhone, setStaffPhone] = useState('')
  const [staffPassword, setStaffPassword] = useState('')
  const [creatingStaff, setCreatingStaff] = useState(false)

  // Portal contact settings
  const [contactEmail, setContactEmail] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [contactWhatsApp, setContactWhatsApp] = useState('')
  const [demoNote, setDemoNote] = useState('')
  const [savingSettings, setSavingSettings] = useState(false)

  // Own password change
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [savingPassword, setSavingPassword] = useState(false)

  const refreshOverview = useCallback(async () => {
    const data = await erpRequest<OverviewResponse>('/api/dev-admin/overview')
    setOverview(data)
    setContactEmail(data.settings.contactEmail)
    setContactPhone(data.settings.contactPhone)
    setContactWhatsApp(data.settings.contactWhatsApp)
    setDemoNote(data.settings.demoNote)
    onSettingsUpdated(data.settings)
    if (!workspaceId && data.workspaces[0]) {
      setWorkspaceId(data.workspaces[0].id)
    }
  }, [onSettingsUpdated, workspaceId])

  useEffect(() => {
    let active = true
    erpRequest<OverviewResponse>('/api/dev-admin/overview')
      .then((data) => {
        if (!active) return
        setOverview(data)
        setContactEmail(data.settings.contactEmail)
        setContactPhone(data.settings.contactPhone)
        setContactWhatsApp(data.settings.contactWhatsApp)
        setDemoNote(data.settings.demoNote)
        onSettingsUpdated(data.settings)
        if (data.workspaces[0]) setWorkspaceId(data.workspaces[0].id)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load developer admin data.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [onSettingsUpdated])

  const filteredUsers = useMemo(() => {
    const list = overview?.users ?? []
    const q = search.trim().toLowerCase()
    if (!q) return list
    return list.filter((u) =>
      [u.name, u.email, u.phone, u.workspaceName, u.workspaceSlug, u.role].some((v) => v.toLowerCase().includes(q)),
    )
  }, [overview?.users, search])

  const handleCreateAccount = async (event: FormEvent) => {
    event.preventDefault()
    setCreatingAccount(true)
    setError('')
    setNotice('')
    try {
      const payload = {
        mode: accountMode,
        ...(accountMode === 'new_workspace'
          ? { workspaceName }
          : { workspaceId, role: userRole === 'owner' ? 'staff' : userRole }),
        name: userName,
        email: userEmail,
        phone: userPhone,
        password: userPassword,
        ...(linkedDemoId ? { demoRequestId: linkedDemoId } : {}),
      }
      const res = await erpRequest<{ ok: boolean; message: string }>('/api/dev-admin/accounts', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      setWorkspaceName('')
      setUserName('')
      setUserEmail('')
      setUserPhone('')
      setUserPassword('')
      setLinkedDemoId(null)
      setNotice(res.message)
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create customer account.')
    } finally {
      setCreatingAccount(false)
    }
  }

  const handleConvertDemo = (demo: DemoRequestRow) => {
    setAccountMode('new_workspace')
    setWorkspaceName(demo.workspaceName)
    setUserName(demo.fullName)
    setUserEmail(demo.email)
    setUserPhone(demo.phone)
    setUserPassword('')
    setLinkedDemoId(demo.id)
    setTab('accounts')
    setError('')
    setNotice(`Pre-filled details from ${demo.fullName} (${demo.workspaceName}). Enter the requested password and click "Create active account".`)
  }

  const handleToggleUserActive = async (user: CustomerUserRow) => {
    setError('')
    setNotice('')
    try {
      await erpRequest(`/api/dev-admin/accounts/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !user.active }),
      })
      setNotice(`${user.email} has been ${user.active ? 'suspended' : 'activated'}.`)
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update account status.')
    }
  }

  const handleResetUserPassword = async (user: CustomerUserRow) => {
    const pw = window.prompt(`Enter a new password (min 8 characters) for ${user.email}:`)
    if (!pw) return
    setError('')
    setNotice('')
    try {
      await erpRequest(`/api/dev-admin/accounts/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ newPassword: pw }),
      })
      setNotice(`Password reset for ${user.email}. Their old sessions were signed out.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.')
    }
  }

  const handleEditUserPhone = async (user: CustomerUserRow) => {
    const nextPhone = window.prompt(`Update phone number for ${user.name} (${user.email}):`, user.phone)
    if (nextPhone === null) return
    setError('')
    setNotice('')
    try {
      await erpRequest(`/api/dev-admin/accounts/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ phone: nextPhone }),
      })
      setNotice(`Updated phone number for ${user.email}.`)
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update phone number.')
    }
  }

  const handleDeleteUser = async (user: CustomerUserRow) => {
    if (!window.confirm(`Delete login account ${user.email}? (Their shop workspace data stays archived on disk.)`)) return
    setError('')
    setNotice('')
    try {
      await erpRequest(`/api/dev-admin/accounts/${user.id}`, { method: 'DELETE' })
      setNotice(`Deleted login account ${user.email}.`)
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete account.')
    }
  }

  const handleDemoStatus = async (demo: DemoRequestRow, status: DemoRequestRow['status']) => {
    setError('')
    setNotice('')
    try {
      await erpRequest(`/api/dev-admin/demo-requests/${demo.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      })
      setNotice(`Demo request from ${demo.fullName} marked as ${status}.`)
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update demo request.')
    }
  }

  const handleDeleteDemo = async (demo: DemoRequestRow) => {
    if (!window.confirm(`Remove demo request from ${demo.fullName}?`)) return
    setError('')
    try {
      await erpRequest(`/api/dev-admin/demo-requests/${demo.id}`, { method: 'DELETE' })
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete demo request.')
    }
  }

  const handleAddDevStaff = async (event: FormEvent) => {
    event.preventDefault()
    setCreatingStaff(true)
    setError('')
    setNotice('')
    try {
      await erpRequest('/api/dev-admin/staff', {
        method: 'POST',
        body: JSON.stringify({ name: staffName, email: staffEmail, phone: staffPhone, password: staffPassword }),
      })
      setStaffName('')
      setStaffEmail('')
      setStaffPhone('')
      setStaffPassword('')
      setNotice('Developer staff account added. They can now sign in via "Dev Admin".')
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add developer staff.')
    } finally {
      setCreatingStaff(false)
    }
  }

  const handleToggleStaffActive = async (member: DevAdminInfo) => {
    setError('')
    setNotice('')
    try {
      await erpRequest(`/api/dev-admin/staff/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !member.active }),
      })
      setNotice(`${member.email} has been ${member.active ? 'disabled' : 'enabled'}.`)
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update developer staff.')
    }
  }

  const handleSaveSettings = async (event: FormEvent) => {
    event.preventDefault()
    setSavingSettings(true)
    setError('')
    setNotice('')
    try {
      const res = await erpRequest<{ ok: boolean; settings: PortalSettings }>('/api/dev-admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ contactEmail, contactPhone, contactWhatsApp, demoNote }),
      })
      onSettingsUpdated(res.settings)
      setNotice('Demo contact details updated. New visitors will see them on the "Try a Demo" tab.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.')
    } finally {
      setSavingSettings(false)
    }
  }

  const handleChangeOwnPassword = async (event: FormEvent) => {
    event.preventDefault()
    setSavingPassword(true)
    setError('')
    setNotice('')
    try {
      const res = await erpRequest<{ ok: boolean; message: string }>('/api/dev-admin/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      setCurrentPassword('')
      setNewPassword('')
      setNotice(res.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password.')
    } finally {
      setSavingPassword(false)
    }
  }

  const pendingCount = overview?.stats.pendingDemoRequests ?? 0

  return (
    <div className="dev-admin-shell">
      <header className="dev-admin-header">
        <div className="dev-admin-brand">
          <img src="/tijori-brand.png" alt="Tijori Jewellery ERP" />
          <div>
            <div className="eyebrow">Developer &amp; Staff Console</div>
            <h1>Tijori Account Portal</h1>
          </div>
        </div>
        <div className="dev-admin-header-right">
          <div className="dev-admin-identity">
            <strong>{admin.name}</strong>
            <span>{admin.email} · {admin.role === 'dev_owner' ? 'Owner' : 'Dev Staff'}</span>
          </div>
          <button type="button" className="workspace-button-secondary" onClick={() => void onLogout()}>
            Sign out
          </button>
        </div>
      </header>

      <main className="dev-admin-body">
        <div className="dev-admin-kpis">
          <div className="dev-kpi-card">
            <span>Pending Demo Requests</span>
            <strong className={pendingCount > 0 ? 'accent' : ''}>{pendingCount}</strong>
          </div>
          <div className="dev-kpi-card">
            <span>Active Customer Users</span>
            <strong>{overview?.stats.activeUsers ?? 0}</strong>
          </div>
          <div className="dev-kpi-card">
            <span>Total User Accounts</span>
            <strong>{overview?.stats.totalUsers ?? 0}</strong>
          </div>
          <div className="dev-kpi-card">
            <span>Shop Workspaces</span>
            <strong>{overview?.stats.totalWorkspaces ?? 0}</strong>
          </div>
        </div>

        <div className="dev-admin-tabs" role="tablist">
          <button type="button" className={tab === 'accounts' ? 'auth-tab active' : 'auth-tab'} onClick={() => setTab('accounts')}>
            Customer Accounts ({overview?.stats.totalUsers ?? 0})
          </button>
          <button type="button" className={tab === 'demos' ? 'auth-tab active' : 'auth-tab'} onClick={() => setTab('demos')}>
            Demo Requests{pendingCount > 0 ? ` (${pendingCount} new)` : ''}
          </button>
          {admin.role === 'dev_owner' && (
            <button type="button" className={tab === 'staff' ? 'auth-tab active' : 'auth-tab'} onClick={() => setTab('staff')}>
              Dev Staff ({overview?.devAdmins.length ?? 0})
            </button>
          )}
          <button type="button" className={tab === 'settings' ? 'auth-tab active' : 'auth-tab'} onClick={() => setTab('settings')}>
            Contact &amp; Security
          </button>
        </div>

        {error && <div className="auth-error">{error}</div>}
        {notice && <div className="auth-success">{notice}</div>}

        {loading ? (
          <div className="workspace-modal-section"><p>Loading developer console...</p></div>
        ) : tab === 'accounts' ? (
          <>
            <form className="workspace-modal-section" onSubmit={handleCreateAccount}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <h3>Create Active Verified User Account</h3>
                  <p>Users created here are immediately verified and can sign in using the main "Sign In" tab.</p>
                </div>
                {linkedDemoId && (
                  <button
                    type="button"
                    className="workspace-button-secondary"
                    onClick={() => setLinkedDemoId(null)}
                  >
                    Clear demo link
                  </button>
                )}
              </div>

              <div className="auth-tabs" style={{ maxWidth: 420, marginBottom: 4 }}>
                <button
                  type="button"
                  className={accountMode === 'new_workspace' ? 'auth-tab active' : 'auth-tab'}
                  onClick={() => setAccountMode('new_workspace')}
                >
                  New shop workspace
                </button>
                <button
                  type="button"
                  className={accountMode === 'existing_workspace' ? 'auth-tab active' : 'auth-tab'}
                  onClick={() => setAccountMode('existing_workspace')}
                  disabled={(overview?.workspaces.length ?? 0) === 0}
                >
                  Add to existing shop
                </button>
              </div>

              <div className="workspace-team-grid">
                {accountMode === 'new_workspace' ? (
                  <label className="auth-field">
                    Shop / business name
                    <input
                      value={workspaceName}
                      onChange={(e) => setWorkspaceName(e.target.value)}
                      placeholder="e.g. Shree Ganesh Jewellers"
                      required
                      minLength={2}
                    />
                  </label>
                ) : (
                  <label className="auth-field">
                    Existing shop workspace
                    <select value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)} required>
                      {(overview?.workspaces ?? []).map((ws) => (
                        <option key={ws.id} value={ws.id}>{ws.name} ({ws.slug})</option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="auth-field">
                  Full name
                  <input
                    value={userName}
                    onChange={(e) => setUserName(e.target.value)}
                    placeholder="e.g. Amit Patel"
                    required
                    minLength={2}
                  />
                </label>

                <label className="auth-field">
                  Email ID
                  <input
                    type="email"
                    value={userEmail}
                    onChange={(e) => setUserEmail(e.target.value)}
                    placeholder="customer@shop.com"
                    required
                  />
                </label>

                <label className="auth-field">
                  Phone number
                  <input
                    type="tel"
                    value={userPhone}
                    onChange={(e) => setUserPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    required
                    minLength={7}
                  />
                </label>

                <label className="auth-field">
                  Requested password (min 8 chars)
                  <input
                    type="text"
                    value={userPassword}
                    onChange={(e) => setUserPassword(e.target.value)}
                    placeholder="Set user's password"
                    required
                    minLength={8}
                  />
                </label>

                {accountMode === 'existing_workspace' && (
                  <label className="auth-field">
                    Role in shop
                    <select value={userRole === 'owner' ? 'staff' : userRole} onChange={(e) => setUserRole(e.target.value as 'admin' | 'staff')}>
                      <option value="staff">Staff</option>
                      <option value="admin">Admin</option>
                    </select>
                  </label>
                )}
              </div>

              <div>
                <button type="submit" className="workspace-button-primary" disabled={creatingAccount}>
                  {creatingAccount ? 'Creating account...' : 'Create active account'}
                </button>
              </div>
            </form>

            <div className="workspace-modal-section">
              <div className="workspace-inline-row" style={{ justifyContent: 'space-between' }}>
                <div>
                  <h3>Manage Active &amp; Suspended Accounts</h3>
                  <p>Search by shop, name, email, or phone number.</p>
                </div>
                <input
                  className="dev-search-input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search accounts..."
                />
              </div>

              {filteredUsers.length === 0 ? (
                <p style={{ padding: '12px 0' }}>No customer accounts found yet. Create your first verified account above or approve a demo request.</p>
              ) : (
                <div className="workspace-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Shop</th>
                        <th>User</th>
                        <th>Email</th>
                        <th>Phone</th>
                        <th>Role</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredUsers.map((user) => (
                        <tr key={user.id}>
                          <td><strong>{user.workspaceName}</strong></td>
                          <td>{user.name}</td>
                          <td>{user.email}</td>
                          <td>{user.phone || '—'}</td>
                          <td><span className="workspace-role-pill">{user.role}</span></td>
                          <td>
                            <span className={user.active ? 'status-badge ok' : 'status-badge low'}>
                              {user.active ? 'Active' : 'Suspended'}
                            </span>
                          </td>
                          <td>
                            <div className="workspace-user-actions">
                              <button type="button" onClick={() => void handleToggleUserActive(user)}>
                                {user.active ? 'Suspend' : 'Activate'}
                              </button>
                              <button type="button" onClick={() => void handleResetUserPassword(user)}>
                                Reset pw
                              </button>
                              <button type="button" onClick={() => void handleEditUserPhone(user)}>
                                Phone
                              </button>
                              <button type="button" onClick={() => void handleDeleteUser(user)}>
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : tab === 'demos' ? (
          <div className="workspace-modal-section">
            <h3>Incoming Demo Requests</h3>
            <p>Click "Create Account" on any verified request to pre-fill their name, shop, email, and phone number.</p>
            {(overview?.demoRequests.length ?? 0) === 0 ? (
              <p style={{ padding: '12px 0' }}>No demo requests yet. New visitors using the "Try a Demo" tab will appear here immediately.</p>
            ) : (
              <div className="workspace-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Status</th>
                      <th>Shop</th>
                      <th>Contact</th>
                      <th>Phone</th>
                      <th>Email</th>
                      <th>Notes</th>
                      <th>Requested</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview?.demoRequests.map((demo) => (
                      <tr key={demo.id}>
                        <td>
                          <span className={demo.status === 'approved' ? 'status-badge ok' : 'status-badge low'}>
                            {demo.status}
                          </span>
                        </td>
                        <td><strong>{demo.workspaceName}</strong></td>
                        <td>{demo.fullName}</td>
                        <td>{demo.phone}</td>
                        <td>{demo.email}</td>
                        <td style={{ maxWidth: 200 }}>{demo.message || '—'}</td>
                        <td>{new Date(demo.createdAt).toLocaleDateString('en-IN')}</td>
                        <td>
                          <div className="workspace-user-actions">
                            {demo.status !== 'approved' && (
                              <button type="button" onClick={() => handleConvertDemo(demo)}>
                                Create Account
                              </button>
                            )}
                            {demo.status === 'new' && (
                              <button type="button" onClick={() => void handleDemoStatus(demo, 'contacted')}>
                                Contacted
                              </button>
                            )}
                            {demo.status !== 'dismissed' && demo.status !== 'approved' && (
                              <button type="button" onClick={() => void handleDemoStatus(demo, 'dismissed')}>
                                Dismiss
                              </button>
                            )}
                            <button type="button" onClick={() => void handleDeleteDemo(demo)}>
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : tab === 'staff' && admin.role === 'dev_owner' ? (
          <>
            <form className="workspace-modal-section" onSubmit={handleAddDevStaff}>
              <h3>Add Developer Staff Member</h3>
              <p>Dev staff can view demo requests and create or manage active customer accounts, but cannot manage other dev staff.</p>
              <div className="workspace-team-grid">
                <label className="auth-field">
                  Full name
                  <input value={staffName} onChange={(e) => setStaffName(e.target.value)} required minLength={2} />
                </label>
                <label className="auth-field">
                  Email address
                  <input type="email" value={staffEmail} onChange={(e) => setStaffEmail(e.target.value)} required />
                </label>
                <label className="auth-field">
                  Phone number (optional)
                  <input type="tel" value={staffPhone} onChange={(e) => setStaffPhone(e.target.value)} />
                </label>
                <label className="auth-field">
                  Password (min 8 chars)
                  <input type="password" value={staffPassword} onChange={(e) => setStaffPassword(e.target.value)} required minLength={8} />
                </label>
              </div>
              <div>
                <button type="submit" className="workspace-button-primary" disabled={creatingStaff}>
                  {creatingStaff ? 'Adding...' : 'Add dev staff'}
                </button>
              </div>
            </form>

            <div className="workspace-modal-section">
              <h3>Developer Team</h3>
              <div className="workspace-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Email</th>
                      <th>Phone</th>
                      <th>Role</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview?.devAdmins.map((member) => (
                      <tr key={member.id}>
                        <td>{member.name}</td>
                        <td>{member.email}</td>
                        <td>{member.phone || '—'}</td>
                        <td><span className="workspace-role-pill">{member.role === 'dev_owner' ? 'Owner' : 'Staff'}</span></td>
                        <td>
                          <span className={member.active ? 'status-badge ok' : 'status-badge low'}>
                            {member.active ? 'Active' : 'Disabled'}
                          </span>
                        </td>
                        <td>
                          {member.role === 'dev_owner' ? (
                            <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>Primary Owner</span>
                          ) : (
                            <div className="workspace-user-actions">
                              <button type="button" onClick={() => void handleToggleStaffActive(member)}>
                                {member.active ? 'Disable' : 'Enable'}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : (
          <>
            <form className="workspace-modal-section" onSubmit={handleSaveSettings}>
              <h3>"Try a Demo" Contact Details</h3>
              <p>These details appear on the public first login page so new visitors can reach you directly for a demo or account activation.</p>
              <div className="workspace-team-grid">
                <label className="auth-field">
                  Support / Sales Email
                  <input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} placeholder="sales@yourdomain.com" />
                </label>
                <label className="auth-field">
                  Support Phone Number
                  <input type="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} placeholder="+91 98765 43210" />
                </label>
                <label className="auth-field">
                  WhatsApp Number (digits with country code)
                  <input type="tel" value={contactWhatsApp} onChange={(e) => setContactWhatsApp(e.target.value)} placeholder="919876543210" />
                </label>
              </div>
              <label className="auth-field">
                Welcome message on "Try a Demo" tab
                <textarea
                  rows={3}
                  className="dev-textarea"
                  value={demoNote}
                  onChange={(e) => setDemoNote(e.target.value)}
                />
              </label>
              <div>
                <button type="submit" className="workspace-button-primary" disabled={savingSettings}>
                  {savingSettings ? 'Saving...' : 'Save contact details'}
                </button>
              </div>
            </form>

            <form className="workspace-modal-section" onSubmit={handleChangeOwnPassword}>
              <h3>Change Developer Password</h3>
              <div className="workspace-team-grid">
                <label className="auth-field">
                  Current password
                  <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
                </label>
                <label className="auth-field">
                  New password (min 8 chars)
                  <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={8} />
                </label>
              </div>
              <div>
                <button type="submit" className="workspace-button-primary" disabled={savingPassword}>
                  {savingPassword ? 'Updating...' : 'Update password'}
                </button>
              </div>
            </form>
          </>
        )}
      </main>
    </div>
  )
}
