import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdCompressSync } from 'node:zlib'

// Point at an isolated npm prefix, never at a DSH profile or a session directory.
const root = resolve(process.env.BENCH_PREFIX || '.')
const load = createRequire(join(root, 'package.json'))
const api = '@deepseek-ai/dsh-api-session-controller'
const { Context } = load('@deepseek-ai/cordis')
const { SessionController } = load(api)
const { ApiSessionList } = load(join(dirname(load.resolve(api)), 'types/list.js'))
const { Config, JsonlSessionPersistence } = load('@deepseek-ai/dsh-session-persistence-jsonl')
const { SESSION_FORMAT_VERSION } = load('@deepseek-ai/dsh-session')
const plugin = process.env.BENCH_PACKED
  ? await import(pathToFileURL(load.resolve('dsh-session-accelerator')))
  : await import('../src/index.js')

const count = Number(process.argv[2] ?? 8592)
assert(Number.isSafeInteger(count) && count > 1 && count <= 100_000)
const staging = await realpath(tmpdir())
const dir = await mkdtemp(join(staging, 'catalog-bench-'))
const ctx = new Context()
try {
  const store = new JsonlSessionPersistence(ctx, Config({ root: dir }))
  for (let i = 0; i < count; ++i) {
    const header = {
      version: SESSION_FORMAT_VERSION, id: `sample-${i}`, createdAt: 1_700_000_000_000 + i,
      cwd: `/example/${i % 226}`, isSeeded: false, delegationDepth: 0
    }
    const file = store.locate(header).path
    const record = store.generationFormat.encodeHeader(header, 0)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, zstdCompressSync(JSON.stringify(record) + '\n'), { flag: 'wx' })
  }

  // Native JSONL, list builder, controller method and Cordis lifecycle. Only
  // the projection reader, caller policy and inactive live registry are fixtures.
  let scans = 0
  const sessions = { list: () => [], get: () => undefined }
  const state = new ApiSessionList({
    sessions,
    sessionQuery: { async listSessions(signal) {
      scans++
      return (await store.list({ signal })).sort((a, b) => b.header.createdAt - a.header.createdAt)
    } },
    sessionProjections: {
      summaryKeys: () => ['title'],
      getProjectionsFromCache: h => ({ asOfSeq: 0, values: { title: h.id } })
    }
  }, 16)
  ctx.provide('sessions', sessions)
  ctx.provide('sessionController', { listState: state })
  const read = async (allows = () => true) => {
    const caller = { listState: state, ctx: { remoteAccess: { allows } } }
    return (await SessionController.prototype.list.call(caller, {}, new AbortController().signal)).items
  }
  const native = state.list
  const reference = await read()
  assert.equal(reference.length, count)
  const run = async (label, times) => {
    const start = scans
    const ms = []
    for (let i = 0; i < times; ++i) {
      const begin = performance.now()
      const result = await read()
      ms.push(+(performance.now() - begin).toFixed(2))
      assert.deepEqual(result, reference)
    }
    console.log({ label, count, scans: scans - start, ms })
    return scans - start
  }
  assert.equal(await run('native warm', 3), 3)
  const fiber = await ctx.plugin(plugin)
  assert.notEqual(state.list, native)
  assert.equal(await run('first accelerated', 1), 1)
  assert.equal(await run('cache hits', 5), 0)
  ctx.emit('api-session/removed', 'sample-0')
  const start = scans
  const [full, one, none] = await Promise.all([
    read(), read(r => r.id === 'sample-1'), read(() => false)
  ])
  assert.equal(scans - start, 1)
  assert.deepEqual(full, reference)
  assert.deepEqual(one, reference.filter(r => r.sessionId === 'sample-1'))
  assert.deepEqual(none, [])
  assert.deepEqual(await read(() => false), [])
  await fiber.dispose()
  assert.equal(state.list, native)
  assert.equal(await run('after unload', 1), 1)
} finally {
  await ctx.fiber.dispose()
  assert.equal(dirname(dir), staging)
  assert.equal(await realpath(dir), dir)
  await rm(dir, { recursive: true, maxRetries: 3 })
}
