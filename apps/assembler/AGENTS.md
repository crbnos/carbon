# assembler

## The rules are the test titles

- No CI workflow runs `cargo test`. Run the crates you touched before you push.
- The tests in `src/jobs.rs` that need Redis return early unless `REDIS_URL` is set. A green run without it proves nothing about leases, claims or cancel.
- Real-model tests skip without fixtures: `convert_parity.rs` and `plan_step_smoke.rs` read `ASSEMBLER_FIXTURES`, the NIST tests in `crates/converter/tests/pmi.rs` read `PMI_FIXTURES`. `probe_real_model` is ignored.

Write a test name as the rule (`a_finish_never_overwrites_a_cancel`), never as the mechanism.

## Rules no test proves yet

- `/health` answers 503 when Redis does not answer `ping` within 2 s.

## Domain terms

- nodeId — a sha1 of a part's quantized vertex positions (`crates/converter/src/nodeid.rs`). Stored graphs, plans and mappings reference it. Convert and plan share one tessellation (`TESSELLATION_LINEAR`, `TESSELLATION_ANGULAR`) so their nodeIds agree.
- `CODE_VERSION` (`src/cache.rs`) — the version in every cache key, the convert file cache and the Redis result pointers alike. Bump it on any converter or planner behaviour change.
- Estimate — the memory a compute is admitted for. It is not a limit: nothing stops a compute from using more, and geometry can be far heavier than its file size, so a job can still get the pod OOM-killed.
- Temp dir — holds the convert cache (`cache_dir`) and downloaded sources. It must be real disk: a memory-backed volume charges all of it to the pod's memory.

## Never

- Swap the FCL or OCCT bridges for parry3d or a pure-Rust CAD library. The planner keys off FCL penetration depths, and another tessellator gives other nodeIds, which breaks stored graphs and plans.
- Change nodeId derivation (`crates/converter/src/nodeid.rs`). Stored graphs and plans reference these ids.
- Spawn a job with a bare `tokio::spawn`. Use `telemetry::spawn_job`: it carries the trace and calls `track`, which the lease heartbeat and cancel depend on.
- Let a signed URL reach a log, span, job record or error. Reqwest errors go through `without_url`, span text through `without_urls`.
- Change the thumbnail camera (`FOV_DEGREES`, `FIT_MARGIN`) without `frameBox` in `packages/viewer/src/ModelCanvas.tsx`, or the reverse.
