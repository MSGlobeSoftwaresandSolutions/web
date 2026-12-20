import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { erpRequest } from './erp-api'
import './AuthGate.css'

export type AuthUserInfo = {
  id: string
  workspaceId: string
  name: string
  email: string
  role: 'owner' | 'admin' | 'staff'
  active: boolean
  createdAt: string
}

export type WorkspaceInfo = {
  id: string
  name: string
  slug: string
  createdAt: string
}

type WorkspaceModalProps = {
  currentUser: AuthUserInfo
  workspace: WorkspaceInfo
  onClose: () => void
  onWorkspaceUpdated: (workspace: WorkspaceInfo) => void
}

export function WorkspaceModal({ currentUser, workspace, onClose, onWorkspaceUpdated }: WorkspaceModalProps) {
  const [tab, setTab] = useState<'shop' | 'team'>('shop')
  const [shopName, setShopName] = useState(workspace.name)
  const [users, setUsers] = useState<AuthUserInfo[]>([])
  const [canManage, setCanManage] = useState(currentUser.role === 'owner' || currentUser.role === 'admin')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [savingPassword, setSavingPassword] = useState(false)
  const [savingShop, setSavingShop] = useState(false)

  const [memberName, setMemberName] = useState('')
  const [memberEmail, setMemberEmail] = useState('')
  const [memberPassword, setMemberPassword] = useState('')
  const [memberRole, setMemberRole] = useState<'staff' | 'admin'>('staff')
  const [addingMember, setAddingMember] = useState(false)

  const loadWorkspace = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await erpRequest<{ ok: boolean; workspace: WorkspaceInfo; canManage: boolean; users: AuthUserInfo[] }>('/api/workspace')
      setShopName(data.workspace.name)
      setCanManage(data.canManage)
      setUsers(data.users)
      onWorkspaceUpdated(data.workspace)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace settings.')
    } finally {
      setLoading(false)
    }
  }, [onWorkspaceUpdated])

  useEffect(() => {
    let active = true
    erpRequest<{ ok: boolean; workspace: WorkspaceInfo; canManage: boolean; users: AuthUserInfo[] }>('/api/workspace')
      .then((data) => {
        if (!active) return
        setShopName(data.workspace.name)
        setCanManage(data.canManage)
        setUsers(data.users)
        onWorkspaceUpdated(data.workspace)
      })
      .catch((err) => {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Unable to load workspace settings.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [onWorkspaceUpdated])

  const handleSaveShopName = async (event: FormEvent) => {
    event.preventDefault()
    setSavingShop(true)
    setError('')
    setStatus('')
    try {
      const data = await erpRequest<{ ok: boolean; workspace: WorkspaceInfo }>('/api/workspace', {
        method: 'PATCH',
        body: JSON.stringify({ name: shopName }),
      })
      onWorkspaceUpdated(data.workspace)
      setStatus('Shop name updated.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update shop name.')
    } finally {
      setSavingShop(false)
    }
  }

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault()
    setSavingPassword(true)
    setError('')
    setStatus('')
    try {
      const data = await erpRequest<{ ok: boolean; message: string }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      setCurrentPassword('')
      setNewPassword('')
      setStatus(data.message || 'Password updated.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change password.')
    } finally {
      setSavingPassword(false)
    }
  }

  const handleAddMember = async (event: FormEvent) => {
    event.preventDefault()
    setAddingMember(true)
    setError('')
    setStatus('')
    try {
      await erpRequest('/api/workspace/users', {
        method: 'POST',
        body: JSON.stringify({
          name: memberName,
          email: memberEmail,
          password: memberPassword,
          role: memberRole,
        }),
      })
      setMemberName('')
      setMemberEmail('')
      setMemberPassword('')
      setMemberRole('staff')
      setStatus('Team member added. They can now sign in with their email and password.')
      await loadWorkspace()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add team member.')
    } finally {
      setAddingMember(false)
    }
  }

  const handleToggleMemberActive = async (member: AuthUserInfo) => {
    setError('')
    setStatus('')
    try {
      await erpRequest(`/api/workspace/users/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !member.active }),
      })
      setStatus(`${member.name} has been ${member.active ? 'deactivated' : 'reactivated'}.`)
      await loadWorkspace()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update team member.')
    }
  }

  const handleToggleMemberRole = async (member: AuthUserInfo) => {
    setError('')
    setStatus('')
    const nextRole = member.role === 'admin' ? 'staff' : 'admin'
    try {
      await erpRequest(`/api/workspace/users/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      })
      setStatus(`${member.name} is now ${nextRole}.`)
      await loadWorkspace()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update role.')
    }
  }

  const handleResetMemberPassword = async (member: AuthUserInfo) => {
    const nextPassword = window.prompt(`Enter a new password (min 8 characters) for ${member.name}:`)
    if (!nextPassword) return
    setError('')
    setStatus('')
    try {
      await erpRequest(`/api/workspace/users/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ newPassword: nextPassword }),
      })
      setStatus(`Password reset for ${member.name}. Their existing sessions have been signed out.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.')
    }
  }

  const handleDownloadBackup = () => {
    const link = document.createElement('a')
    link.href = '/api/workspace/backup'
    link.download = `${workspace.slug}-backup.db`
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  return (
    <div className="workspace-modal-backdrop" role="dialog" aria-modal="true" aria-label="Workspace settings">
      <div className="workspace-modal">
        <div className="workspace-modal-header">
          <div>
            <div className="eyebrow">Workspace &amp; Account</div>
            <h2>{workspace.name}</h2>
          </div>
          <button type="button" className="workspace-button-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="auth-tabs" style={{ marginBottom: 0 }}>
          <button
            type="button"
            className={tab === 'shop' ? 'auth-tab active' : 'auth-tab'}
            onClick={() => setTab('shop')}
          >
            Shop &amp; Security
          </button>
          <button
            type="button"
            className={tab === 'team' ? 'auth-tab active' : 'auth-tab'}
            onClick={() => setTab('team')}
            disabled={!canManage}
            title={canManage ? undefined : 'Only owners and admins can manage team members'}
          >
            Team Members{canManage ? ` (${users.length})` : ''}
          </button>
        </div>

        {error && <div className="auth-error">{error}</div>}
        {status && <div className="auth-success">{status}</div>}

        {loading ? (
          <p style={{ color: '#94a3b8' }}>Loading workspace settings...</p>
        ) : tab === 'shop' ? (
          <>
            {canManage && (
              <form className="workspace-modal-section" onSubmit={handleSaveShopName}>
                <h3>Shop details</h3>
                <div className="workspace-inline-row">
                  <label className="auth-field">
                    Shop / Business name
                    <input
                      value={shopName}
                      onChange={(event) => setShopName(event.target.value)}
                      required
                      minLength={2}
                      maxLength={120}
                    />
                  </label>
                  <button type="submit" className="workspace-button-primary" disabled={savingShop}>
                    {savingShop ? 'Saving...' : 'Save name'}
                  </button>
                </div>
                <p>Workspace ID: <code>{workspace.slug}</code> — your data is isolated in its own encrypted-at-rest database file.</p>
              </form>
            )}

            <form className="workspace-modal-section" onSubmit={handleChangePassword}>
              <h3>Change your password</h3>
              <p>Signed in as <strong>{currentUser.name}</strong> ({currentUser.email}).</p>
              <div className="workspace-team-grid">
                <label className="auth-field">
                  Current password
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                    required
                  />
                </label>
                <label className="auth-field">
                  New password (min 8 chars)
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    required
                    minLength={8}
                  />
                </label>
              </div>
              <div>
                <button type="submit" className="workspace-button-primary" disabled={savingPassword}>
                  {savingPassword ? 'Updating...' : 'Update password'}
                </button>
              </div>
            </form>

            {canManage && (
              <div className="workspace-modal-section">
                <h3>Backup workspace database</h3>
                <p>Download a consistent SQLite backup snapshot containing all inventory, bills, customers, suppliers, workshop jobs, and savings schemes for {workspace.name}.</p>
                <div>
                  <button type="button" className="workspace-button-secondary" onClick={handleDownloadBackup}>
                    Download SQLite backup (.db)
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <form className="workspace-modal-section" onSubmit={handleAddMember}>
              <h3>Add staff or admin account</h3>
              <div className="workspace-team-grid">
                <label className="auth-field">
                  Full name
                  <input
                    value={memberName}
                    onChange={(event) => setMemberName(event.target.value)}
                    placeholder="e.g. Priya Sharma"
                    required
                    minLength={2}
                  />
                </label>
                <label className="auth-field">
                  Email address
                  <input
                    type="email"
                    value={memberEmail}
                    onChange={(event) => setMemberEmail(event.target.value)}
                    placeholder="staff@yourshop.com"
                    required
                  />
                </label>
                <label className="auth-field">
                  Temporary password (min 8 chars)
                  <input
                    type="password"
                    value={memberPassword}
                    onChange={(event) => setMemberPassword(event.target.value)}
                    required
                    minLength={8}
                  />
                </label>
                <label className="auth-field">
                  Role
                  <select value={memberRole} onChange={(event) => setMemberRole(event.target.value as 'staff' | 'admin')}>
                    <option value="staff">Staff (inventory, billing &amp; workshop)</option>
                    <option value="admin">Admin (full access + team &amp; backups)</option>
                  </select>
                </label>
              </div>
              <div>
                <button type="submit" className="workspace-button-primary" disabled={addingMember}>
                  {addingMember ? 'Adding...' : 'Add team member'}
                </button>
              </div>
            </form>

            <div className="workspace-modal-section">
              <h3>Current team</h3>
              <div className="workspace-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Email</th>
                      <th>Role</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((member) => (
                      <tr key={member.id}>
                        <td>{member.name}</td>
                        <td>{member.email}</td>
                        <td><span className="workspace-role-pill">{member.role}</span></td>
                        <td>
                          <span className={member.active ? 'status-badge ok' : 'status-badge low'}>
                            {member.active ? 'Active' : 'Disabled'}
                          </span>
                        </td>
                        <td>
                          {member.role === 'owner' ? (
                            <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>Owner</span>
                          ) : (
                            <div className="workspace-user-actions">
                              <button type="button" onClick={() => void handleToggleMemberRole(member)}>
                                Make {member.role === 'admin' ? 'staff' : 'admin'}
                              </button>
                              <button type="button" onClick={() => void handleResetMemberPassword(member)}>
                                Reset pw
                              </button>
                              {member.id !== currentUser.id && (
                                <button type="button" onClick={() => void handleToggleMemberActive(member)}>
                                  {member.active ? 'Disable' : 'Enable'}
                                </button>
                              )}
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
        )}
      </div>
    </div>
  )
}
