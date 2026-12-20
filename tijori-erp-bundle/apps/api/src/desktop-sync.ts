import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  exportDatabaseSnapshot,
  hasSyncChanges,
  mergeDatabaseSnapshot,
  syncSnapshotSchema,
  type SyncMergeStats,
} from './sync-engine.js'
import type { SyncHub } from './sync-hub.js'

export type DesktopSyncConfig = {
  serverUrl: string
  token: string
  clientId: string
  email: string
  userName: string
  workspaceId: string
  workspaceName: string
  autoSync: boolean
  lastSyncedAt: string | null
  lastError: string | null
  lastStats: SyncMergeStats | null
}

export type DesktopSyncState = 'disconnected' | 'connected' | 'syncing' | 'offline' | 'auth_error'

export type DesktopSyncPublicStatus = {
  mode: 'desktop'
  connected: boolean
  state: DesktopSyncState
  serverUrl: string | null
  email: string | null
  userName: string | null
  workspaceId: string | null
  workspaceName: string | null
  autoSync: boolean
  lastSyncedAt: string | null
  lastError: string | null
  lastStats: SyncMergeStats | null
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Enter a valid server URL, such as https://erp.yourdomain.com or http://localhost:4000.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Server URL must start with https:// or http://.')
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '')
}

function resolveSqlitePathFromUrl(databaseUrl: string): string {
  if (!databaseUrl.startsWith('file:')) {
    throw new Error('Desktop sync requires a local SQLite DATABASE_URL starting with file:.')
  }
  const rawPath = databaseUrl.slice(5)
  return resolve(rawPath)
}

export class DesktopSyncClient {
  private readonly configPath: string
  private readonly databasePath: string
  private readonly syncHub: SyncHub
  private config: DesktopSyncConfig | null = null
  private state: DesktopSyncState = 'disconnected'
  private sseAbort: AbortController | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private debounceTimer: NodeJS.Timeout | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private syncInFlight: Promise<DesktopSyncPublicStatus> | null = null
  private syncQueued = false
  private stopped = false

  constructor(options: { dataDir: string; databaseUrl: string; syncHub: SyncHub }) {
    mkdirSync(options.dataDir, { recursive: true })
    this.configPath = join(options.dataDir, 'sync-config.json')
    this.databasePath = resolveSqlitePathFromUrl(options.databaseUrl)
    this.syncHub = options.syncHub
    this.loadConfig()
  }

  private loadConfig(): void {
    try {
      if (!existsSync(this.configPath)) return
      const parsed = JSON.parse(readFileSync(this.configPath, 'utf8')) as Partial<DesktopSyncConfig>
      if (parsed.serverUrl && parsed.token && parsed.workspaceId) {
        this.config = {
          serverUrl: parsed.serverUrl,
          token: parsed.token,
          clientId: parsed.clientId || randomUUID(),
          email: parsed.email || '',
          userName: parsed.userName || '',
          workspaceId: parsed.workspaceId,
          workspaceName: parsed.workspaceName || '',
          autoSync: parsed.autoSync !== false,
          lastSyncedAt: parsed.lastSyncedAt ?? null,
          lastError: parsed.lastError ?? null,
          lastStats: parsed.lastStats ?? null,
        }
        this.state = 'offline'
      }
    } catch {
      this.config = null
      this.state = 'disconnected'
    }
  }

  private saveConfig(): void {
    if (!this.config) {
      rmSync(this.configPath, { force: true })
      return
    }
    writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), { encoding: 'utf8', mode: 0o600 })
  }

  getStatus(): DesktopSyncPublicStatus {
    if (!this.config) {
      return {
        mode: 'desktop',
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
      }
    }
    return {
      mode: 'desktop',
      connected: true,
      state: this.state,
      serverUrl: this.config.serverUrl,
      email: this.config.email,
      userName: this.config.userName,
      workspaceId: this.config.workspaceId,
      workspaceName: this.config.workspaceName,
      autoSync: this.config.autoSync,
      lastSyncedAt: this.config.lastSyncedAt,
      lastError: this.config.lastError,
      lastStats: this.config.lastStats,
    }
  }

  start(): void {
    this.stopped = false
    if (this.config?.autoSync) {
      this.startRealtimeListener()
      this.startPolling()
      void this.syncNow()
    }
  }

  stop(): void {
    this.stopped = true
    this.stopBackgroundLoops()
  }

  private stopBackgroundLoops(): void {
    if (this.sseAbort) {
      this.sseAbort.abort()
      this.sseAbort = null
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  async connect(input: {
    serverUrl: string
    mode: 'login' | 'register'
    email: string
    password: string
    ownerName?: string
    workspaceName?: string
    autoSync?: boolean
  }): Promise<DesktopSyncPublicStatus> {
    const serverUrl = normalizeServerUrl(input.serverUrl)
    const endpoint = input.mode === 'register' ? '/api/auth/register' : '/api/auth/login'
    const body =
      input.mode === 'register'
        ? {
            workspaceName: input.workspaceName ?? '',
            ownerName: input.ownerName ?? '',
            email: input.email,
            password: input.password,
          }
        : { email: input.email, password: input.password }

    const response = await fetch(`${serverUrl}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tijori-Client': 'desktop',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })

    const payload = (await response.json().catch(() => null)) as {
      ok?: boolean
      message?: string
      token?: string
      user?: { name?: string; email?: string }
      workspace?: { id?: string; name?: string }
    } | null

    if (!response.ok || !payload?.token || !payload.workspace?.id) {
      throw new Error(payload?.message || `Unable to connect (${response.status}). Check your server URL and credentials.`)
    }

    this.stopBackgroundLoops()
    this.config = {
      serverUrl,
      token: payload.token,
      clientId: this.config?.clientId || randomUUID(),
      email: payload.user?.email || input.email,
      userName: payload.user?.name || '',
      workspaceId: payload.workspace.id,
      workspaceName: payload.workspace.name || '',
      autoSync: input.autoSync !== false,
      lastSyncedAt: null,
      lastError: null,
      lastStats: null,
    }
    this.saveConfig()
    this.state = 'connected'

    const status = await this.syncNow()
    if (this.config.autoSync && !this.stopped) {
      this.startRealtimeListener()
      this.startPolling()
    }
    return status
  }

  async disconnect(): Promise<DesktopSyncPublicStatus> {
    const previous = this.config
    this.stopBackgroundLoops()
    this.config = null
    this.state = 'disconnected'
    this.saveConfig()

    if (previous) {
      fetch(`${previous.serverUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${previous.token}` },
        signal: AbortSignal.timeout(5_000),
      }).catch(() => {})
    }

    return this.getStatus()
  }

  setAutoSync(enabled: boolean): DesktopSyncPublicStatus {
    if (!this.config) return this.getStatus()
    this.config.autoSync = enabled
    this.saveConfig()
    if (enabled && !this.stopped) {
      this.startRealtimeListener()
      this.startPolling()
      void this.syncNow()
    } else {
      this.stopBackgroundLoops()
    }
    return this.getStatus()
  }

  scheduleSync(): void {
    if (!this.config?.autoSync || this.stopped || this.state === 'auth_error') return
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.syncNow()
    }, 650)
    this.debounceTimer.unref?.()
  }

  async syncNow(): Promise<DesktopSyncPublicStatus> {
    if (!this.config) return this.getStatus()
    if (this.syncInFlight) {
      this.syncQueued = true
      return this.syncInFlight
    }

    this.syncInFlight = this.performExchange().finally(() => {
      this.syncInFlight = null
      if (this.syncQueued && this.config?.autoSync && !this.stopped && this.state !== 'auth_error') {
        this.syncQueued = false
        this.scheduleSync()
      }
    })
    return this.syncInFlight
  }

  private async performExchange(): Promise<DesktopSyncPublicStatus> {
    const config = this.config
    if (!config) return this.getStatus()
    this.state = 'syncing'

    try {
      const localSnapshot = exportDatabaseSnapshot(this.databasePath)
      const response = await fetch(`${config.serverUrl}/api/sync/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.token}`,
        },
        body: JSON.stringify({
          clientId: config.clientId,
          snapshot: localSnapshot,
        }),
        signal: AbortSignal.timeout(45_000),
      })

      if (response.status === 401) {
        this.state = 'auth_error'
        config.lastError = 'Your cloud session expired. Please sign in again to resume syncing.'
        this.saveConfig()
        this.stopBackgroundLoops()
        return this.getStatus()
      }

      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean
        message?: string
        snapshot?: unknown
        stats?: SyncMergeStats
      } | null

      if (!response.ok || !payload?.ok || !payload.snapshot) {
        throw new Error(payload?.message || `Sync failed (${response.status})`)
      }

      const remoteSnapshot = syncSnapshotSchema.parse(payload.snapshot)
      const localStats = mergeDatabaseSnapshot(this.databasePath, remoteSnapshot)

      const combinedStats: SyncMergeStats = {
        inserted: (payload.stats?.inserted ?? 0) + localStats.inserted,
        updated: (payload.stats?.updated ?? 0) + localStats.updated,
        skipped: (payload.stats?.skipped ?? 0) + localStats.skipped,
        conflicts: (payload.stats?.conflicts ?? 0) + localStats.conflicts,
      }

      config.lastSyncedAt = new Date().toISOString()
      config.lastError = null
      config.lastStats = combinedStats
      this.state = 'connected'
      this.saveConfig()

      if (hasSyncChanges(localStats)) {
        this.syncHub.notifyChange('desktop', 'sync', { path: '/api/sync/exchange' })
      }
    } catch (error) {
      if (this.config) {
        this.state = 'offline'
        this.config.lastError = error instanceof Error ? error.message : 'Unable to reach the web server.'
        this.saveConfig()
      }
    }

    return this.getStatus()
  }

  private startPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = setInterval(() => {
      if (this.config?.autoSync && !this.stopped && this.state !== 'auth_error') {
        void this.syncNow()
      }
    }, 30_000)
    this.pollTimer.unref?.()
  }

  private startRealtimeListener(backoffMs = 2000): void {
    if (this.stopped || !this.config?.autoSync || this.state === 'auth_error') return
    if (this.sseAbort) this.sseAbort.abort()
    const controller = new AbortController()
    this.sseAbort = controller
    const currentConfig = this.config

    const scheduleReconnect = () => {
      if (this.stopped || !this.config?.autoSync || this.state === 'auth_error') return
      if (this.sseAbort !== controller) return
      const nextDelay = Math.min(30_000, backoffMs * 2)
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null
        this.startRealtimeListener(nextDelay)
      }, backoffMs)
      this.reconnectTimer.unref?.()
    }

    const url = `${currentConfig.serverUrl}/api/sync/events?clientId=${encodeURIComponent(currentConfig.clientId)}`
    fetch(url, {
      headers: {
        Accept: 'text/event-stream',
        Authorization: `Bearer ${currentConfig.token}`,
      },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401) {
          this.state = 'auth_error'
          if (this.config) {
            this.config.lastError = 'Your cloud session expired. Please sign in again to resume syncing.'
            this.saveConfig()
          }
          this.stopBackgroundLoops()
          return
        }
        if (!response.ok || !response.body) {
          scheduleReconnect()
          return
        }

        if (this.state === 'offline') {
          this.state = 'connected'
        }

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        while (!controller.signal.aborted) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const chunks = buffer.split(/\r?\n\r?\n/)
          buffer = chunks.pop() ?? ''

          for (const chunk of chunks) {
            if (!chunk || chunk.startsWith(':')) continue
            let eventName = 'message'
            for (const line of chunk.split(/\r?\n/)) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim()
              }
            }
            if (eventName === 'data-changed') {
              void this.syncNow()
            }
          }
        }
        scheduleReconnect()
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          scheduleReconnect()
        }
      })
  }
}
