# DSH Session Accelerator

[中文说明](docs/zh.md) · [Benchmark](docs/benchmark.md) · [Contributing](CONTRIBUTING.md)

A reversible Host plugin for DeepSeek Harness. When several clients ask for the same session list, one native scan serves the group. For the next 15 seconds the plugin reuses summaries of detached sessions. DSH still computes live rows and checks visibility for each caller.

## Why it exists

In one anonymized Windows installation, **8,592 session directories across 226 project directories** took about **0.77 seconds of wall time** and **2.1 CPU seconds** to enumerate and stat in a standalone probe. No transcripts were read. These are aggregate observations, not an installation speedup claim. This repository contains no records from that installation.

The [reproducible benchmark](docs/benchmark.md) generates its own compressed headers and verifies list order, visibility and restoration. It does not require access to any real history.

## Use

1. Run `npm pack` in a checkout, or use an existing local tarball.
2. In DSH, open **Plugins → Add plugin** and select the local package. **Session list accelerator** applies to the current profile. The package pins the tested DSH build in [its manifest](package.json); do not override a compatibility refusal.
3. Use the session list as usual. The first request scans normally. Repeated requests within the window can skip the scan. No settings, separate server or database are required.
4. Disable in **Plugins** to restore native listing, or uninstall to remove the package as well. Follow any restart prompt from DSH. No data export or migration is needed.

Check the Host log for `Session accelerator active` after activation. `Session accelerator inactive` means the instance was skipped even if the plugin is enabled.

## Scope and limits

On DSH 0.3.0-alpha.1 the plugin also compresses large title inputs, skill review windows and system sections in detached in-memory checkpoints. It checks on startup and every five minutes. Reading a value restores it, as does unloading the plugin. This leaves the JSON files unchanged and does not limit live session memory. The initial native load still happens before compression.

- Only the Host controller's session list is accelerated. Direct persistence calls, search, transcript reads, startup scans in other services and rendering are unchanged. A full response still costs time proportional to its size.
- The cache is in process memory and may include titles, paths and projection fields. It never writes a second history or sends telemetry. Added and removed sessions invalidate the snapshot. Changes made by another process can lag until the next refresh. Use native listing for strict cross-process freshness.
- The plugin decorates an internal method on one controller instance, before DSH filters results for the caller. It does not edit DSH files. An incompatible or already decorated instance is left alone with a warning. Check compatibility again after upstream changes.

## Development

Run `npm test` with Node.js 24. No runtime dependencies or build step. See the [benchmark guide](docs/benchmark.md) for the optional integration dependencies. Licensed under [MIT](LICENSE).
