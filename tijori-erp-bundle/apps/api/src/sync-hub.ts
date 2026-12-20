import type { FastifyReply } from 'fastify'

export type SyncEventPayload = {
  version: number
  workspaceId: string
  source: 'web' | 'desktop' | 'sync'
  path?: string
  originClientId?: string
  timestamp: string
}

type Subscriber = {
  reply: FastifyReply
  clientId?: string
  keepaliveTimer: NodeJS.Timeout
}

export class SyncHub {
  private readonly versions = new Map<string, number>()
  private readonly subscribers = new Map<string, Set<Subscriber>>()

  getVersion(workspaceId: string): number {
    return this.versions.get(workspaceId) ?? 0
  }

  subscribe(workspaceId: string, reply: FastifyReply, clientId?: string): void {
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    raw.flushHeaders?.()

    let workspaceSubs = this.subscribers.get(workspaceId)
    if (!workspaceSubs) {
      workspaceSubs = new Set()
      this.subscribers.set(workspaceId, workspaceSubs)
    }

    const subscriber: Subscriber = {
      reply,
      clientId,
      keepaliveTimer: setInterval(() => {
        try {
          if (!raw.destroyed && !raw.writableEnded) {
            raw.write(': ping\n\n')
          }
        } catch {
          cleanup()
        }
      }, 25_000),
    }

    const cleanup = () => {
      clearInterval(subscriber.keepaliveTimer)
      const current = this.subscribers.get(workspaceId)
      if (current) {
        current.delete(subscriber)
        if (current.size === 0) this.subscribers.delete(workspaceId)
      }
    }

    subscriber.keepaliveTimer.unref?.()
    workspaceSubs.add(subscriber)

    raw.on('close', cleanup)
    raw.on('error', cleanup)

    const hello: SyncEventPayload = {
      version: this.getVersion(workspaceId),
      workspaceId,
      source: 'web',
      timestamp: new Date().toISOString(),
    }
    raw.write(`event: connected\ndata: ${JSON.stringify(hello)}\n\n`)
  }

  notifyChange(
    workspaceId: string,
    source: SyncEventPayload['source'],
    options?: { path?: string; originClientId?: string },
  ): number {
    const nextVersion = this.getVersion(workspaceId) + 1
    this.versions.set(workspaceId, nextVersion)

    const workspaceSubs = this.subscribers.get(workspaceId)
    if (!workspaceSubs || workspaceSubs.size === 0) return nextVersion

    const payload: SyncEventPayload = {
      version: nextVersion,
      workspaceId,
      source,
      ...(options?.path ? { path: options.path } : {}),
      ...(options?.originClientId ? { originClientId: options.originClientId } : {}),
      timestamp: new Date().toISOString(),
    }
    const frame = `event: data-changed\ndata: ${JSON.stringify(payload)}\n\n`

    for (const subscriber of workspaceSubs) {
      if (options?.originClientId && subscriber.clientId === options.originClientId) {
        continue
      }
      const raw = subscriber.reply.raw
      if (raw.destroyed || raw.writableEnded) {
        clearInterval(subscriber.keepaliveTimer)
        workspaceSubs.delete(subscriber)
        continue
      }
      try {
        raw.write(frame)
      } catch {
        clearInterval(subscriber.keepaliveTimer)
        workspaceSubs.delete(subscriber)
      }
    }

    return nextVersion
  }

  closeAll(): void {
    for (const workspaceSubs of this.subscribers.values()) {
      for (const subscriber of workspaceSubs) {
        clearInterval(subscriber.keepaliveTimer)
        try {
          if (!subscriber.reply.raw.destroyed && !subscriber.reply.raw.writableEnded) {
            subscriber.reply.raw.end()
          }
        } catch {
          // Ignore close errors during shutdown.
        }
      }
    }
    this.subscribers.clear()
  }
}
