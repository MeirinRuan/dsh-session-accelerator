import { addAbortListener } from 'node:events'
import { scheduler } from 'node:timers/promises'
import { compactHistory } from './history.js'

export const name = 'session-accelerator'
export const inject = ['sessionController', 'sessions']
const lifetime = 15_000

// The native controller applies its caller-specific policy AFTER this operation.
// Never memoize the response of the remote method itself.
export function apply(ctx) {
  if (ctx.get) ctx.effect(() => compactHistory(ctx), 'session-accelerator: history')
  const state = ctx.sessionController.listState
  if (typeof state?.list !== 'function' || typeof state.summaryFor !== 'function' ||
      Object.hasOwn(state, 'list') || !Object.isExtensible(state)) {
    ctx.logger.warn('Session accelerator inactive: unsupported or already decorated list')
    return
  }

  const native = state.list
  let cache, flight, expiry, disposed = false
  function invalidate() {
    clearTimeout(expiry)
    cache = undefined
    // Existing readers may finish, but a newer caller must not join their scan.
    flight = undefined
  }
  ctx.on('api-session/added', invalidate)
  ctx.on('api-session/removed', invalidate)

  function scan() {
    const job = { controller: new AbortController(), readers: 0 }
    flight = job
    job.result = Promise.resolve().then(async () => {
      const rows = await native.call(state, job.controller.signal)
      if (flight === job && !job.controller.signal.aborted) {
        const attached = new Set(ctx.sessions.list().map(session => session.id))
        cache = {
          attached,
          cold: rows.filter(row => !attached.has(row.sessionId)),
          expires: performance.now() + lifetime
        }
        expiry = setTimeout(invalidate, lifetime).unref()
      }
      return rows
    }).finally(() => {
      if (flight === job) flight = undefined
    })
    return job
  }

  async function list(signal) {
    if (disposed || arguments.length > 1) return native.apply(this, arguments)
    signal?.throwIfAborted()
    const hit = cache
    if (hit && performance.now() < hit.expires) {
      const live = ctx.sessions.list()
      if (live.length === hit.attached.size && live.every(s => hit.attached.has(s.id))) {
        // Match the native stable tie order: live before cold, then creation order.
        const rows = await copyRows(hit.cold, signal)
        if (hit !== cache) return native.call(state, signal)
        const current = [...live].sort((a, b) =>
          b.header.createdAt - a.header.createdAt || a.id.localeCompare(b.id)
        ).map(s => state.summaryFor(s))
        return current.concat(rows).sort((a, b) => b.updatedAt - a.updatedAt)
      }
    }
    if (hit) invalidate()
    const job = flight && !flight.controller.signal.aborted ? flight : scan()
    const rows = await join(job, signal)
    return copyRows(rows, signal)
  }

  ctx.effect(() => {
    Object.defineProperty(state, 'list', { value: list, configurable: true, writable: true })
    return () => {
      disposed = true
      invalidate()
      if (state.list === list) delete state.list
    }
  }, 'session-accelerator: list')
  ctx.logger.info('Session accelerator active: 15s list cache')
}

async function join(job, signal) {
  ++job.readers
  let listener
  try {
    if (!signal) return await job.result
    const cancelled = new Promise((_, reject) => {
      listener = addAbortListener(signal, () => reject(signal.reason))
    })
    return await Promise.race([job.result, cancelled])
  } finally {
    listener?.[Symbol.dispose]()
    if (--job.readers === 0 && signal?.aborted) job.controller.abort()
  }
}

// Do not let a consumer mutate another reader's nested projection values.
async function copyRows(rows, signal) {
  signal?.throwIfAborted()
  const copy = []
  let start = performance.now()
  for (let i = 0; i < rows.length; i += 128) {
    copy.push(...structuredClone(rows.slice(i, i + 128)))
    if (performance.now() - start >= 8) {
      await scheduler.yield()
      signal?.throwIfAborted()
      start = performance.now()
    }
  }
  return copy
}
