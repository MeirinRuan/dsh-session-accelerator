# Contributing

Run `npm test` before submitting a change. For compatibility changes, run the [integration benchmark](docs/benchmark.md) with the targeted DSH release and check disable and re-enable behavior. Changes must preserve DSH's per-request authorization, cancellation and native ordering.

Use synthetic fixtures. Do not attach transcripts, session IDs, local paths, profile dumps, access tokens or screenshots of private work. For performance reports, include aggregate counts, platform, versions, timing boundaries, and separate cache hits from misses.
