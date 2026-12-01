# assembler

The geometry service: a Rust axum HTTP service over C++ FCL (collision) and OpenCASCADE (CAD). It converts STEP to a
GLB and an assembly graph, plans disassembly motion, and optimises, compacts, thumbnails and fetches models. Every
action is an async job. The work lives in the workspace crates under `crates/`; this guide covers them too, except
`crates/optimize`, which has its own guide.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test name states one rule. List them from the repo root (the cargo workspace is `crates/*` + `apps/assembler`).
Listing compiles the tests first, so it needs FCL and OCCT (see Typecheck):

```bash
cargo test -p assembler -- --list
cargo test -p collision -p converter -p planner -p thumbnail -p draco-bridge -- --list
```

- No CI workflow runs `cargo test`. Run the crates you touched before you push.
- The tests in `src/jobs.rs` that need Redis return early unless `REDIS_URL` is set. A green run without it proves
  nothing about leases, claims or cancel.
- Real-model tests skip without fixtures: `convert_parity.rs` and `plan_step_smoke.rs` read `ASSEMBLER_FIXTURES`,
  the NIST tests in `crates/converter/tests/pmi.rs` read `PMI_FIXTURES`. `probe_real_model` is ignored.
- `crates/collision/tests/calibration.rs` is the FCL parity guard: it replays `calibration.json`, made with
  python-fcl, and asserts the same contacts and distances.
- The caller's polling and resubmits are tested in
  `packages/jobs/src/inngest/functions/tasks/assembler-client.test.ts`.

Write a test name as the rule (`a_finish_never_overwrites_a_cancel`), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- `/health` answers 503 when Redis does not answer `ping` within 2 s.
- A job canceled while it waited for memory is dropped right after `acquire`, before any compute.
- A failed compact, PMI read or thumbnail inside an optimize job is a warning; the job still succeeds
  (`src/actions/optimize.rs`).
- A torus face far larger than its part is meshed from its boundary (`SLIVER_TORUS_RATIO`,
  `ASSEMBLER_FLAT_TORI`).
- `render_png` refuses a Draco-compressed GLB.
- `/events` is mounted only when `dispatch::from_env` is Lambda.
- On Lambda a response waits at most `LAMBDA_FLUSH_WAIT` for its spans to export.
- Redis connects and replies are bounded and retried (`connect` in `src/jobs.rs`).

## Where to start reading

- Routes, auth and job creation: `create_job` in `src/main.rs`; request bodies: `parse` in `src/request.rs`.
- Job state, leases, cancel and outputs: `JobStore` in `src/jobs.rs` (`finish`, `heartbeat`, `poll`).
- Memory admission: `Admission` in `src/admission.rs`; the compute deadline: `src/compute.rs`.
- One action end to end, with the ingest extras: `src/actions/optimize.rs`.
- The STEP read and meshing: `crates/occt-bridge/src/occt.cc` (`CarbonAlgoFactory`, `mesh_for`).
- The planner: `plan_step_observed` in `crates/planner/src/steps.rs`.

## Domain terms

- **nodeId** — a sha1 of a part's quantized vertex positions (`crates/converter/src/nodeid.rs`). Stored graphs,
  plans and mappings reference it. Convert and plan share one tessellation (`TESSELLATION_LINEAR`,
  `TESSELLATION_ANGULAR`) so their nodeIds agree.
- **`CODE_VERSION`** (`src/cache.rs`) — the version in every cache key, the convert file cache and the Redis result
  pointers alike. Bump it on any converter or planner behaviour change.
- **Queued** — a job `pending` or `starting`, waiting for a source slot or memory. It becomes `running` after
  admission, and `runAssemblerJob` starts the job's time budget there.
- **Lease** — `asm:lease:{id}`, held by the process running a job. A working job with no lease ends `WORKER_LOST`,
  and the caller resubmits.
- **Estimate** — the memory a compute is admitted for. It is not a limit: nothing stops a compute from using more,
  and geometry can be far heavier than its file size, so a job can still get the pod OOM-killed.
- **Ingest** — one `/v1/optimize` job that reads the raw once and can add the `compact`, `thumbnail` and `pmi`
  outputs.
- **PMI** — dimensions, tolerances, datums and saved views, read by `read_pmi` in world mm. The JSON contract is
  `packages/viewer/src/pmi.ts`.
- **Box proxy** — a part whose mesh passed its deadline (`ASSEMBLER_PART_MESH_SECONDS`) becomes its bounding box.
  The optimize result names those parts in `warnings`.
- **Temp dir** — holds the convert cache (`cache_dir`) and downloaded sources. It must be real disk: a memory-backed
  volume charges all of it to the pod's memory.

## Never

- Swap the FCL or OCCT bridges for parry3d or a pure-Rust CAD library. The planner keys off FCL penetration depths,
  and another tessellator gives other nodeIds, which breaks stored graphs and plans.
- Change nodeId derivation (`crates/converter/src/nodeid.rs`). Stored graphs and plans reference these ids.
- Spawn a job with a bare `tokio::spawn`. Use `telemetry::spawn_job`: it carries the trace and calls `track`, which
  the lease heartbeat and cancel depend on.
- Let a signed URL reach a log, span, job record or error. Reqwest errors go through `without_url`, span text
  through `without_urls`.
- Change the thumbnail camera (`FOV_DEGREES`, `FIT_MARGIN`) without `frameBox` in
  `packages/viewer/src/ModelCanvas.tsx`, or the reverse.

## How it connects

- **`@carbon/jobs`** — `runAssemblerJob` (`assembler-client.ts`) submits each job with signed upload URLs and a
  callback, polls `GET /v1/jobs/{id}`, and cancels a job it gives up on. The task files beside it build the requests.
- **ERP production** — `invalidateAssemblyPlanCache` and `invalidateAssemblyModelCache` call `/v1/cache/invalidate`
  (best effort).
- **`@carbon/viewer`** — renders the GLB, plan and PMI the service writes.
- **Crates** — `apps/assembler` → `planner` → `converter` → `occt-bridge`; `planner` → `collision`.
  The app also uses `optimize` (see `crates/optimize/AGENTS.md`) and `thumbnail`.
- **`@carbon/dev`** — `crbn up` runs the service, built in one cargo target dir shared by every worktree
  (`assemblerCargoTargetDir`).
- **Tracing** — reads the same `OTEL_*` variables as `packages/logger` (`src/telemetry.rs`).

## Typecheck

```bash
cargo check -p assembler
```

Build scripts compile the C++ bridges, so even a check needs the native libraries: `brew install fcl`,
OCCT from `apps/assembler/scripts/build-occt.sh`, and Draco. Each `build.rs` reads its prefix variable
(`OCCT_PREFIX`, `FCL_PREFIX`, `DRACO_PREFIX`) before its default. The Docker build is described in the
`Dockerfile` header. Run the service locally. `REDIS_URL` is required; dev mode needs no
`ASSEMBLER_SERVICE_API_KEY` and accepts private hosts:

```bash
REDIS_URL=redis://localhost:6379 ASSEMBLER_DEV_MODE=true cargo run -p assembler
```

## Design records

- `.ai/plans/2026-07-10-geometry-service-rust-rewrite.md`
- `.ai/specs/2026-07-15-assembler-deployment.md`, `.ai/specs/2026-07-15-assembler-model-pipeline.md`
- `.ai/specs/2026-10-26-step-pmi-viewer.md`
