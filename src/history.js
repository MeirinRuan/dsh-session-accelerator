import { serialize, deserialize } from 'node:v8'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { scheduler } from 'node:timers/promises'

const fields = ['titleInput', 'moyuSkillEvolutionWindow', 'systemSections']

// Keep the payload outside the JS heap until the first actual read. DSH
// selects keys and checks ver/seq before reading val, even on a full list.
function lazyValue(bytes) {
  return function read() {
    const value = deserialize(zstdDecompressSync(bytes))
    Object.defineProperty(this, 'val', { value, writable: true })
    return value
  }
}

export function compactHistory(ctx) {
  const compacted = new WeakSet()
  let stopped = false, timer
  function records() {
    const table = ctx.get('sessionProjectionCache')?.table
    return typeof table?.records?.entries === 'function' ? table.records : undefined
  }
  async function sweep() {
    let packed = 0, deadline = performance.now() + 6
    for (const [id, record] of records() ?? []) {
      if (ctx.sessions.get(id)) continue
      for (const key of fields) {
        const row = record.rows?.[key]
        if (!row) continue
        const prop = Object.getOwnPropertyDescriptor(row, 'val')
        if (!prop?.configurable || !prop.writable || !prop.enumerable) continue
        const data = serialize(prop.value)
        if (data.length < 4096) continue
        // Do not retain the compressor's entire scratch buffer for a small result.
        const get = lazyValue(Uint8Array.from(zstdCompressSync(data)))
        Object.defineProperty(row, 'val', { get })
        compacted.add(get)
        ++packed
      }
      if (performance.now() >= deadline) {
        await scheduler.yield()
        if (stopped) return
        deadline = performance.now() + 6
      }
    }
    if (packed) ctx.logger.info(`Session accelerator compressed ${packed} historical values`)
  }
  function run() {
    sweep().catch(error => ctx.logger.warn(`History compression skipped: ${error.message}`))
      .finally(() => { if (!stopped) timer = setTimeout(run, 300_000).unref() })
  }
  run()
  return () => {
    stopped = true
    clearTimeout(timer)
    for (const record of records()?.values() ?? []) {
      for (const key of fields) {
        const row = record.rows?.[key]
        if (row && compacted.has(Object.getOwnPropertyDescriptor(row, 'val')?.get)) void row.val
      }
    }
  }
}
