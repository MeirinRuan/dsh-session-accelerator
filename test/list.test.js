import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { apply } from '../src/index.js'
import { compactHistory } from '../src/history.js'

test('cold checkpoints round-trip on read and unload without changing live rows', async () => {
  const value = { text: '历史'.repeat(5000), number: -0 }
  const row = () => ({ seq: 42, ver: 1, val: structuredClone(value) })
  const cold = { rows: { titleInput: row(), systemSections: row(), title: row() } }
  const live = { rows: { titleInput: row() } }
  const records = new Map([['a', cold], ['b', live]])
  const { promise, resolve, reject } = Promise.withResolvers()
  const stop = compactHistory({
    get: () => ({ table: { records } }), sessions: { get: id => id === 'b' },
    logger: { info: resolve, warn: reject }
  })
  await promise
  const getter = row => Object.getOwnPropertyDescriptor(row, 'val').get
  assert.ok(getter(cold.rows.titleInput))
  assert.equal(getter(live.rows.titleInput), undefined)
  assert.equal(getter(cold.rows.title), undefined)
  assert.deepEqual(structuredClone(cold.rows.titleInput), row())
  assert.equal(getter(cold.rows.titleInput), undefined)
  assert.ok(getter(cold.rows.systemSections))
  stop()
  assert.equal(getter(cold.rows.systemSections), undefined)
  assert.deepEqual(cold.rows.systemSections, row())
})

function fixture(t, read) {
  const events = new EventEmitter()
  const live = new Map()
  const cold = { sessionId: 'cold', updatedAt: 3, projections: { values: { title: 'A' } } }
  let calls = 0
  class State {
    summaryFor(s) { return { sessionId: s.id, updatedAt: s.time, running: s.running } }
    async list(signal) {
      ++calls
      if (read) return read(signal, calls)
      return [...live.values()].map(s => this.summaryFor(s)).concat(structuredClone(cold))
        .sort((a, b) => b.updatedAt - a.updatedAt)
    }
  }
  const state = new State()
  let dispose
  const ctx = {
    sessions: { list: () => [...live.values()] }, sessionController: { listState: state },
    on: events.on.bind(events), effect(fn) { dispose = fn() }, logger: { warn() {}, info() {} }
  }
  const stop = () => { events.removeAllListeners(); dispose() }
  const native = state.list
  apply(ctx)
  t.after(stop)
  return { ctx, state, native, stop, live, cold, events, calls: () => calls }
}

test('a burst shares one scan, not nested objects', async t => {
  const f = fixture(t)
  const results = await Promise.all(Array.from({ length: 32 }, () => f.state.list()))
  results[0][0].projections.values.title = 'changed'
  assert.deepEqual(results[1], [f.cold])
  assert.deepEqual(await f.state.list(), [f.cold])
  assert.equal(f.calls(), 1)
})

test('live state is recomputed and live rows win ties', async t => {
  const f = fixture(t)
  const live = { id: 'live', header: { createdAt: 1 }, time: 1, running: false }
  f.live.set(live.id, live)
  assert.equal((await f.state.list())[0].sessionId, 'cold')
  live.time = 3
  live.running = true
  assert.deepEqual((await f.state.list())[0], f.state.summaryFor(live))
  assert.equal(f.calls(), 1)
  f.live.clear()
  assert.deepEqual(await f.state.list(), [f.cold])
  assert.equal(f.calls(), 2)
})

test('add and remove invalidate; stale completion cannot replace a new scan', async t => {
  const slow = Promise.withResolvers()
  const f = fixture(t, (_, n) => n === 1 ? slow.promise : [{ sessionId: String(n) }])
  const pending = f.state.list()
  f.events.emit('api-session/added')
  const newer = await f.state.list()
  slow.resolve([])
  await pending
  assert.deepEqual(await f.state.list(), newer)
  f.events.emit('api-session/removed')
  assert.notDeepEqual(await f.state.list(), newer)
  assert.equal(f.calls(), 3)
})

test('a single cancelled reader cannot cancel a peer', async t => {
  const gate = Promise.withResolvers()
  const f = fixture(t, async signal => { await gate.promise; signal.throwIfAborted(); return [] })
  const ac = new AbortController()
  const a = f.state.list(ac.signal)
  const b = f.state.list()
  ac.abort()
  await assert.rejects(a, { name: 'AbortError' })
  gate.resolve()
  assert.deepEqual(await b, [])
  assert.equal(f.calls(), 1)
})

test('the last cancellation retires an unresponsive scan', async t => {
  const gate = Promise.withResolvers()
  let first
  const f = fixture(t, (signal, n) => {
    if (n > 1) return []
    first = signal
    return gate.promise
  })
  const ac = new AbortController()
  const pending = f.state.list(ac.signal)
  ac.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(first.aborted)
  assert.deepEqual(await f.state.list(), [])
  gate.resolve([{ sessionId: 'obsolete' }])
  await setImmediate()
  assert.deepEqual(await f.state.list(), [])
  assert.equal(f.calls(), 2)
})

test('expiration releases the snapshot, not a periodic scan', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t)
  await f.state.list()
  f.cold.updatedAt++
  t.mock.timers.tick(15_001)
  assert.equal(f.calls(), 1)
  assert.deepEqual(await f.state.list(), [f.cold])
  assert.equal(f.calls(), 2)
})

test('an error is propagated without poisoning the next read', async t => {
  const f = fixture(t, (_, n) => { if (n === 1) throw Error('offline'); return [] })
  await assert.rejects(f.state.list(), /offline/)
  assert.deepEqual(await f.state.list(), [])
})

test('unloading restores the instance and a retained function delegates', async t => {
  const f = fixture(t)
  const retained = f.state.list.bind(f.state)
  await retained()
  f.stop()
  assert.equal(f.state.list, f.native)
  assert.equal(Object.hasOwn(f.state, 'list'), false)
  await retained()
  assert.equal(f.calls(), 2)
})

test('never stacks wrappers or removes a later decorator', t => {
  const f = fixture(t)
  const wrapped = f.state.list
  apply(f.ctx)
  assert.equal(f.state.list, wrapped)
  const later = async () => []
  f.state.list = later
  f.stop()
  assert.equal(f.state.list, later)
})

test('an incompatible host stays native and reports the skip', () => {
  const state = Object.freeze({ list: async () => [] })
  let warning
  apply({ sessionController: { listState: state }, logger: { warn(message) { warning = message } } })
  assert.match(warning, /inactive/)
})
