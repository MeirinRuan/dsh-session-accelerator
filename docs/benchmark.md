# Reproduce the list benchmark

Use Node.js 24.22.3 and an empty temporary npm prefix outside the checkout. The plugin needs no runtime dependencies. The benchmark uses the pinned host's own JSONL encoder, persistence provider, list builder, controller method and Cordis lifecycle.

```sh
export BENCH_PREFIX="$(mktemp -d)"
npm install --prefix "$BENCH_PREFIX" --no-save --ignore-scripts @deepseek-ai/dsh@0.3.0-alpha.1
node --expose-internals bench/catalog.js 8592
```

PowerShell:

```powershell
$env:BENCH_PREFIX = (New-Item -Type Directory (Join-Path $env:TEMP ([guid]::NewGuid()))).FullName
npm install --prefix $env:BENCH_PREFIX --no-save --ignore-scripts '@deepseek-ai/dsh@0.3.0-alpha.1'
node --expose-internals bench/catalog.js 8592
```

The benchmark uses a new temporary directory for every run and removes its generated data on exit. The npm prefix is separate and can be removed after testing. Do not point the prefix at a DSH profile.

## What is measured

The fixture contains 8,592 generated Zstandard JSONL headers distributed over 226 synthetic directories. There are no messages. The test supplies a minimal query adapter, an empty live registry, title-only projections and simulated permission predicates. It compares every row with a warmed native reference, checks three simultaneous readers with different permissions, disposes the plugin and verifies native scanning returns. Timings exclude seeding and assertions.

One Windows run, Node.js 24.22.3, DSH 0.3.0-alpha.1, milliseconds per complete list:

| Phase | Observations (ms) | Native scans |
| --- | --- | ---: |
| Native, warmed | 438.38, 438.42, 425.29 | 3 |
| First accelerated request | 477.84 | 1 |
| Cache hits | 27.51, 19.50, 19.08, 27.91, 19.07 | 0 |
| After unload | 418.51 | 1 |

Hits saved repeated enumeration. The initial request paid extra copying cost. This is not a UI, idle CPU, disk-cold or full-profile benchmark. Larger projections, a busy live registry and frequent membership changes can reduce the benefit.

The separate field observation in the README used two metadata-only traversals with three workers (771 and 776 ms elapsed). It establishes the scale of the problem only. No real IDs, titles, project names, paths or transcripts were exported to create the fixture.
