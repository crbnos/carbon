<div align="center">
  <a href="https://carbon.ms">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/carbon-word-dark.svg" />
      <img height="72" alt="Carbon" src=".github/assets/readme/carbon-word-light.svg" />
    </picture>
  </a>

  <h3>Build hardware at the speed of software</h3>

  <p>
    Carbon combines ERP, MRP, MES and QMS.<br />
    Plan materials, run the shop floor, manage quality and track actual costs in one system.
  </p>

  <p><strong>Hard tech unicorns build on Carbon.</strong></p>

  <p>
    <a href="https://app.carbon.ms"><strong>Start 30-day trial</strong></a> ·
    <a href="https://carbon.ms/self-hosted"><strong>Self-host</strong></a> ·
    <a href="https://docs.carbon.ms"><strong>Docs</strong></a> ·
    <a href="https://docs.carbon.ms/api"><strong>API</strong></a> ·
    <a href="https://docs.carbon.ms/api/mcp"><strong>MCP</strong></a> ·
    <a href="https://discord.gg/yGUJWhNqzy"><strong>Discord</strong></a> ·
    <a href="https://github.com/orgs/crbnos/projects/1/views/1"><strong>Roadmap</strong></a>
  </p>

  <p>
    <a href="https://github.com/crbnos/carbon/stargazers"><img src="https://img.shields.io/github/stars/crbnos/carbon?style=flat-square&logo=github&label=Stars&color=000000&labelColor=000000" alt="GitHub stars" /></a>
    <a href="https://discord.gg/yGUJWhNqzy"><img src="https://img.shields.io/badge/Discord-000000?style=flat-square&logo=discord&logoColor=white" alt="Discord" /></a>
    <img src="https://img.shields.io/badge/TypeScript-000000?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/React-000000?style=flat-square&logo=react&logoColor=white" alt="React" />
    <img src="https://img.shields.io/badge/Postgres-000000?style=flat-square&logo=postgresql&logoColor=white" alt="Postgres" />
    <img src="https://img.shields.io/badge/Rust-000000?style=flat-square&logo=rust&logoColor=white" alt="Rust" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-000000?style=flat-square" alt="License: AGPL-3.0" /></a>
  </p>
</div>

<br />

<a href="https://carbon.ms">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/assembly-dark.webp" />
    <img alt="Carbon assembly instructions: step-by-step 3D work instructions authored from the CAD model" src=".github/assets/readme/assembly-light.webp" />
  </picture>
</a>

<table>
  <tr>
    <td width="33%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/sales-orders-dark.webp" />
        <img alt="Sales orders list with status, linked jobs and order totals" src=".github/assets/readme/sales-orders-light.webp" />
      </picture>
      <p align="center"><sub><b>One record from quote to cash.</b> Link quotes, orders, jobs and invoices.</sub></p>
    </td>
    <td width="33%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/bom-dark.webp" />
        <img alt="Multi-level bill of materials with planning and supersession" src=".github/assets/readme/bom-light.webp" />
      </picture>
      <p align="center"><sub><b>Generate configurations from rules.</b> Control BOMs, routings and revisions.</sub></p>
    </td>
    <td width="33%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/traceability-dark.webp" />
        <img alt="Lot and serial traceability graph" src=".github/assets/readme/traceability-light.webp" />
      </picture>
      <p align="center"><sub><b>Trace every unit to its source.</b> Follow lot and serial genealogy in both directions.</sub></p>
    </td>
  </tr>
</table>

<br />

## Contents

- [Why Carbon](#why-carbon)
- [Features](#features)
- [Get Carbon](#get-carbon)
- [API & MCP](#api--mcp)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Monorepo](#monorepo)
- [Local Development](#local-development)
- [Commands](#commands)
- [Security](#security)
- [Contributing](#contributing)
- [License](#license)

<br />

## Why Carbon

Manufacturing teams often run planning, production, quality and accounting in separate systems. That creates predictable problems:

- BOMs and revisions are re-keyed between engineering and production
- Material shortages surface after work has started
- Job costs and quality records are reconstructed after the fact
- Integrations depend on vendor-specific tools and consultants

Carbon puts ERP, MRP, MES and QMS in **one Postgres database you can inspect, own and extend**. Engineering, planning, production, quality and accounting update the same data, without synchronization jobs between separate product databases.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/where-carbon-fits-dark.webp" />
    <img alt="Where Carbon fits: your sales tools (CRM and quoting, online store, customer portal) send orders in, and your factory (machines and robots, sensors and testing, your own software) gets work out, both through the Carbon API. In the middle, Carbon plans, runs and tracks the work: orders, planning, scheduling, shop floor, quality and inventory, all on one shared Postgres database. Analytics sees across all three." src=".github/assets/readme/where-carbon-fits-light.webp" width="900" />
  </picture>
</p>

Carbon is an open-source alternative to [NetSuite](https://carbon.ms/compare/netsuite), [Epicor](https://carbon.ms/compare/epicor), [SAP Business One](https://carbon.ms/compare/sap-business-one), [Plex](https://carbon.ms/compare/plex), [Odoo](https://carbon.ms/compare/odoo) and [ERPNext](https://carbon.ms/compare/erpnext). It supports complex assembly, contract manufacturing, configure-to-order and high-mix, low-volume production. See [all comparisons](https://carbon.ms/compare).

<br />

## Features

|                              |                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------- |
| **ERP — Inventory & Costing** | Quotes, orders, purchasing, inventory, invoicing and actual job costs             |
| **MRP — Planning**            | Demand, supply planning, versioned BOMs and routings, finite-capacity scheduling  |
| **MES — Execution**           | Digital travelers, operator terminals, 3D instructions, barcode and labor capture |
| **QMS — Quality**             | Inspections, FAI, nonconformance, CAPA, calibration and risk management           |
| **Traceability**              | Forward and backward lot and serial genealogy                                     |
| **Engineering**               | Multi-level BOMs, revisions, change orders, supersession and product configuration |
| **Accounting**                | General ledger, journals, multi-entity, multi-currency and accounting integrations |
| **Workflows**                 | Rule-based automation with triggers, actions and run history                      |
| **Maintenance & Assets**      | Scheduled maintenance, fixed assets and kanban replenishment                      |
| **API, Webhooks & MCP**       | Typed REST operations, event-driven webhooks and a permission-aware MCP server    |
| **Custom Fields**             | Extend records without changing the core schema                                   |
| **Integrations**              | Onshape, SolidWorks, Paperless Parts, Linear, Jira, Slack, Ramp, Stripe and Zebra |

See the [full roadmap](https://github.com/orgs/crbnos/projects/1/views/1) for what's next.

**Technical highlights**

- Generated types shared by the database, application and API
- Postgres row-level security and tenant-scoped records
- Role- and attribute-based access for employees, customers and suppliers
- Realtime database subscriptions
- Shared identity and permissions across the application, API and MCP server
- Explicit dependency graphs for manufacturing operations
- Rust geometry services for STEP conversion and assembly motion planning

<br />

## Get Carbon

| | |
| --- | --- |
| **Carbon Cloud** | Managed application, database, updates and backups. [Start a 30-day trial](https://app.carbon.ms) without a sales call. |
| **Self-hosted** | Run Carbon in your VPC, on-prem or air-gapped. See the [self-hosting guide](https://carbon.ms/self-hosted). |
| **Develop locally** | Run the application and supporting services from source. Follow [Local Development](#local-development). |

<br />

## API & MCP

The [**Carbon API**](https://docs.carbon.ms/api) exposes the same manufacturing operations used by the application. Each operation validates its input, updates dependent records and enforces the authenticated identity's permissions. Operations are available through two interfaces with the same arguments:

- **HTTP:** `POST https://app.carbon.ms/api/v1/{module}/{operation}`, with a published [OpenAPI spec](https://app.carbon.ms/api/v1/openapi.json) for [generating a typed client](https://docs.carbon.ms/api/sdks) in any language
- **[MCP](https://docs.carbon.ms/api/mcp):** as tools for hosted or local AI agents, scoped to the permissions of the API key or signed-in user

Create a key under **Settings → API Keys**, then:

```bash
curl -X POST https://app.carbon.ms/api/v1/sales/getSalesOrders \
  -H "Authorization: Bearer $CARBON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "args": { "limit": 10 } }'
```

Self-hosted deployments serve the same API at `/api/v1`. The [Data API](https://docs.carbon.ms/api/data) provides direct access to permitted tables and views when an operation is not available in the service layer.

API keys and MCP are included with Business and Enterprise plans. Using them in a self-hosted deployment requires a commercial license.

<br />

## Architecture

ERP and MES are React Router apps over a single Postgres database. Permissions (row-level security), computed totals and change events live in the database itself; background work runs through Inngest, which calls back into the ERP to execute jobs. The [architecture guide](https://docs.carbon.ms/docs/building/architecture) follows one click all the way down.

<a href="https://docs.carbon.ms/docs/building/architecture">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/architecture-dark.webp" />
    <img alt="How Carbon works: 1, shop floor staff, office staff, customers and suppliers, and your code and AI use Carbon; 2, inside Carbon, the MES for the shop floor and the ERP for the office, the API and MCP, both save to one shared database that decides who can see what and keeps totals correct, and screens update live; 3, after each save, background jobs send email and Slack, sync accounting, call webhooks, run workflows and sync Linear and Jira, plus search and the audit log." src=".github/assets/readme/architecture-light.webp" width="900" />
  </picture>
</a>

## Building E2E Systems

Carbon is intended to be the core of a bespoke end-to-end manufacturing system. We provide an `apps/starter` and allow you to build a custom sales and shop-floor engine with Carbon at the center.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/build-on-carbon-dark.webp" />
  <img alt="Build on Carbon: 1, you connect your own app and scripts through the API, AI agents through MCP and reports through the Data API; 2, Carbon gives every way in the same permissions as the person or API key and the same actions the Carbon app uses, on one shared database; 3, Carbon tells others through webhooks, workflows and integrations such as Onshape, SolidWorks, Slack, Xero and Jira." src=".github/assets/readme/build-on-carbon-light.webp" width="900" />
</picture>

<br />

## Tech Stack

| Layer          | Technology                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Apps           | [React Router 7](https://reactrouter.com) on [Vite](https://vite.dev), [TypeScript](https://www.typescriptlang.org/) |
| UI             | [Tailwind 4](https://tailwindcss.com), [Radix](https://radix-ui.com), [React Aria](https://react-spectrum.adobe.com/react-aria/), [TanStack Table and Query](https://tanstack.com) |
| Forms          | [Zod](https://zod.dev) with `@carbon/form`                                                       |
| Database       | [Postgres](https://www.postgresql.org) with row-level security, [PostgREST](https://postgrest.org) and [Kysely](https://kysely.dev) |
| API            | [oRPC](https://orpc.unnoq.com) with OpenAPI, [MCP](https://modelcontextprotocol.io) server       |
| AI             | [AI SDK](https://ai-sdk.dev) (Anthropic, OpenAI)                                                  |
| Jobs & events  | [Inngest](https://inngest.com)                                                                    |
| Cache          | [Redis](https://redis.io)                                                                         |
| 3D & CAD       | [three.js](https://threejs.org) / react-three-fiber; Rust with [OpenCASCADE](https://dev.opencascade.org) and [FCL](https://github.com/flexible-collision-library/fcl) |
| Documents      | [React PDF](https://react-pdf.org), [React Email](https://react.email), [TipTap](https://tiptap.dev) |
| i18n           | [Lingui](https://lingui.dev)                                                                      |
| Tooling        | [pnpm](https://pnpm.io), [Turborepo](https://turbo.build), [oxlint](https://oxc.rs/docs/guide/usage/linter), [oxfmt](https://oxc.rs/docs/guide/usage/formatter), [Vitest](https://vitest.dev) |
| Docs           | [Next.js](https://nextjs.org) + [Fumadocs](https://fumadocs.dev)                                  |
| Hosting        | [AWS](https://aws.amazon.com) via [SST](https://sst.dev), or self-hosted with Docker              |

<br />

## Monorepo

A [pnpm](https://pnpm.io) + [Turborepo](https://turbo.build) monorepo:

```
carbon
├── apps         # ERP, MES and the Rust assembler
├── packages     # shared TypeScript packages
├── crates       # Rust crates behind the assembler (CAD conversion, collision, motion planning)
└── docs         # docs.carbon.ms, with content and glossary as @carbon/content
```

### `/apps`

| App         | Description                                                     |
| ----------- | --------------------------------------------------------------- |
| `erp`       | ERP: sales, purchasing, inventory, planning, quality, accounting |
| `mes`       | MES: the shop floor app, run on tablets next to the machines    |
| `assembler` | Rust geometry service: STEP → GLB and assembly motion planning  |
| `academy`   | Training                                                        |
| `starter`   | Example app built on the API                                    |

### `/packages`

| Package                  | Description                                                                  |
| ------------------------ | ---------------------------------------------------------------------------- |
| `@carbon/database`       | Schema, migrations, generated types and database clients                     |
| `@carbon/auth`           | Authentication, RBAC, sessions, API keys and OAuth                           |
| `@carbon/api`            | API contract: the generated operation manifest behind the Carbon API and MCP |
| `@carbon/react`          | Shared UI components (Radix, React Aria, Tailwind)                           |
| `@carbon/form`           | `ValidatedForm` and field components for zod + FormData                      |
| `@carbon/jobs`           | Inngest background jobs: events, integrations, notifications, workflows      |
| `@carbon/planning`       | MRP and scheduling engines                                                   |
| `@carbon/documents`      | PDFs, email templates, ZPL labels, QR and barcodes                           |
| `@carbon/printing`       | Printer routing, label queue and ProxyBox delivery                           |
| `@carbon/viewer`         | 3D models and animated assembly instructions (react-three-fiber)             |
| `@carbon/files`          | File handling: images, HEIC, CAD formats                                     |
| `@carbon/tiptap`         | Rich-text editor extensions and components                                   |
| `@carbon/onboarding`     | Implementation Hub: guided company setup                                     |
| `@carbon/notifications`  | Notification event taxonomy shared by apps and jobs                          |
| `@carbon/workflows-core` | Community-licensed contracts for workflow triggers                           |
| `@carbon/locale`         | Lingui i18n runtime for ERP and MES                                          |
| `@carbon/lib`            | Server utilities: event system, Inngest client, SMTP, Slack                  |
| `@carbon/kv`             | Redis client and rate limiting                                               |
| `@carbon/env`            | Validated environment variables, secrets kept server-side                    |
| `@carbon/logger`         | Isomorphic logger built on LogTape                                           |
| `@carbon/utils`          | Pure shared utilities (dates, precision, BOM, formatting)                    |
| `@carbon/stripe`         | Stripe billing (Carbon Cloud only)                                           |
| `@carbon/ee`             | Enterprise features and integrations (commercial license)                    |
| `@carbon/checks`         | Conformance checks that keep the codebase consistent                         |
| `@carbon/dev`            | The `crbn` dev CLI: worktrees, Docker stacks, dev URLs                       |
| `@carbon/harness`        | Harness for AI coding agents working on this repo                            |
| `@carbon/config`         | Shared Vitest, TypeScript and Tailwind configuration                         |

<br />

## Local Development

**Prerequisites:** [Docker](https://docs.docker.com/get-docker/), [Node.js](https://nodejs.org) 26.14.0+ (see `.nvmrc`) and [pnpm](https://pnpm.io) (via Corepack, which Node 26 no longer bundles). On Windows, use WSL or Git Bash.

```bash
git clone https://github.com/crbnos/carbon.git && cd carbon
npm install --global corepack@0.36.0 && corepack enable && pnpm install
cp .env.example .env
pnpm dev
```

`pnpm dev` boots the whole backend in Docker (Postgres, PostgREST, auth, storage, realtime, Inngest, Redis and a mail catcher), applies migrations, generates types and starts the apps:

| Surface      | URL                      |
| ------------ | ------------------------ |
| ERP          | http://localhost:3000    |
| MES          | http://localhost:3001    |
| API          | http://localhost:54321   |

Sign in as `test@carbon.ms`: the dev stack seeds that user and skips the magic link. To fill a company with a full demo story (items, BOMs, orders, jobs, inspections, journals), seed one of the industry datasets (`satellite`, `robotics`, `precision`, `motor`):

```bash
pnpm db:seed:dev -- --email test@carbon.ms --dataset satellite
```

No external accounts are needed to run locally. Email, Google/Microsoft sign-in, Stripe, PostHog and AI providers are all optional and configured in `.env`; see [environment variables](https://docs.carbon.ms/docs/platform/self-hosting/environment-variables).

### Claude Code cloud sessions and other agents

Set `SESSION_SECRET` in the cloud environment’s secret settings before booting the stack (generate a value with `openssl rand -hex 32`).

`scripts/cloud-dev.sh` boots the stack in a Claude Code cloud container: run it from the repo root, or from a `SessionStart` hook in your own Claude Code settings. It selects the Node of `.nvmrc`, installing it when the container's is older, starts `crbn up --no-portless` in the background and points `agent-browser` at the preinstalled Chrome. The ERP answers on `http://localhost:3000` a few minutes later. Its dev server listens about 40 s in, and from then on a request waits for the database instead of failing. Run by hand rather than from a hook, the script prints a file to `source` for the session's `PATH` and settings.

To take the image pull (about 50 s on a fresh container) out of that wait, put this in the environment's Setup script (cloud environment menu, Edit). It installs dependencies, starts Docker and pulls the images the default stack boots, then stops; the environment keeps the result for new sessions, and the guard makes it harmless on a branch without the script:

```bash
cd carbon && [ -f scripts/cloud-dev.sh ] && bash scripts/cloud-dev.sh --prepare || true
```

Add `--database` to also keep a migrated and seeded database and Vite's dependency cache. It boots the whole stack once, through the login page and the app shell, which takes about 75 s with the images present, then stops everything with the Docker volumes and `apps/erp/node_modules/.vite` kept. A new session applies only the migrations its branch added, skips the RLS sync and the seed (about 30 s), and skips Vite's dependency pre-bundling (about 15 s). The default shared stack keeps a separate database for this checkout in the shared Postgres container; `crbn down` preserves that database and the shared services:

```bash
cd carbon && [ -f scripts/cloud-dev.sh ] && bash scripts/cloud-dev.sh --prepare --database || true
```

Seconds from boot start to the login page being served on a 4-core container, with the Docker daemon down and a cold page cache (as after a restore):

| Kept by the environment | Login page | App shell |
|---|---|---|
| Nothing (a fresh container) | 152 | 168 |
| The images | 74 | 88 |
| The images and the database | 44 | 58 |
| The images, the database and Vite's cache | 29 | 41 |

The script sets `CARBON_DEV_CLOUD=1`, and only that switch turns on the container-only boot steps, so these cloud-specific behaviors do not apply to a developer’s own `pnpm dev`:

- `crbn up` starts `dockerd` itself when it is installed but not running (root on Linux).
- The ERP dev server starts before the database is migrated and holds requests until it is, and Vite warms up the login page and app shell at start.
- The boot passes `--no-regen`: a fresh volume applies every migration, so the type and swagger regeneration would run in every new container (about 30 s) to rewrite committed generated files. The Database types workflow verifies that committed database types match the migrations.
- `BOT_PROTECTION=none`, so `test@carbon.ms` can sign in from a script or a browser automation without the Cloudflare Turnstile widget.
- A browser for checking the UI: Chrome is in the container (`/usr/bin/google-chrome`, which adds `--no-sandbox` for root) and the script installs `agent-browser`, the CLI the `/auth` and `/test` skills drive it with (pinned by `AGENT_BROWSER_VERSION`; about 4 s, in the background at boot, or in `--prepare`), and sets `AGENT_BROWSER_EXECUTABLE_PATH`. From a cold browser, opening the login page, signing in as the bypass user and reaching the dashboard takes about 15 s; the next page about 8 s the first time.

### Worktrees and the `crbn` CLI

`pnpm dev` is shorthand for `crbn up --no-portless`. Run `source ./setup.sh` once to put `crbn` on your `PATH` and you get a separate, isolated stack per git worktree, so several branches can run side by side, each on its own HTTPS `.dev` URLs via [portless](https://github.com/vercel-labs/portless):

```bash
crbn checkout -b feat/my-thing   # new branch + worktree off HEAD
crbn up                          # boot this worktree's stack at erp.<branch>.dev
crbn checkout 760                # check out PR #760 into its own worktree
crbn status | down | reset       # ports and health, stop, wipe and reboot
```

The full command reference is in the [local development guide](https://docs.carbon.ms/docs/building/local-development).

<details>
<summary><h3>Optional: the <code>assembler</code> geometry service</h3></summary>

`assembler` is a Rust service over the C++ libraries OpenCASCADE (OCCT), FCL, Draco and OpenBLAS. It converts STEP files to 3D models and assembly graphs, plans assembly sequences and renders model thumbnails. ERP/MES run fine without it — set it up only if you need those.

It builds on macOS and Linux. On Windows, run the stack inside WSL2 and follow the Linux steps.

1. **Native libraries and build tools**, once per machine.

   macOS (Homebrew):

   ```bash
   brew install fcl draco openblas cmake ninja
   ```

   Debian/Ubuntu (other distributions: the same libraries from their package manager):

   ```bash
   sudo apt install build-essential pkg-config libssl-dev curl git cmake ninja-build libfcl-dev libdraco-dev libopenblas-dev
   ```

2. **Rust**, through rustup. Not the distribution's `cargo`: the locked dependencies need Rust 1.88 or later, and Ubuntu's is 1.75. `crbn` refuses an older `cargo` that comes first on PATH and says where it found it.

   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   . "$HOME/.cargo/env"   # this shell: rustup's cargo ahead of any older one on PATH
   ```

3. **OCCT**, a patched static OpenCASCADE, built once per machine (~15–30 min) into `~/.cache/carbon-occt/8.0.0-p1` and shared by every worktree. Re-running it is a no-op:

   ```bash
   ./apps/assembler/scripts/build-occt.sh
   ```

4. **Run it**: pick Assembler in `crbn up`. `crbn` first checks steps 1–3 and lists everything still missing, with the commands that install it. It then runs `cargo run --release -p assembler`, building into `~/.cache/carbon-cargo-target`, which every worktree shares: the first build takes several minutes, later ones rebuild only what changed. The `asm |` lines show the build, then `assembler (rust) listening on …` once the service is up; from the worktree root, `curl -sf "$(sed -n 's/^ASSEMBLER_SERVICE_URL=//p' .env.local)/health"` checks it. `crbn up --all` leaves the assembler out while anything is missing, and names what.

A library installed somewhere else: point the build at it with `FCL_PREFIX`, `DRACO_PREFIX` or `OCCT_PREFIX`. `crbn` checks those paths, and `build-occt.sh <prefix>` builds OCCT into `OCCT_PREFIX`.

</details>

<details>
<summary><h3>Restoring a production snapshot</h3></summary>

To restore a production database snapshot locally, use `crbn restore`. It handles both plain-text `.backup` and custom-format `.dump` archives, drops and rebuilds the public schema, fits the backup to your stack's auth/storage/realtime schemas, verifies that every index, constraint, trigger and policy landed, realigns internal sequences, resets storage metadata, then applies any migrations the backup predates and regenerates types. If verification fails, it exits nonzero and applies no migrations.

1. Export a backup of your production database with `pg_dump`.
2. Run it from your worktree root:

   ```bash
   crbn restore /path/to/db_cluster.backup
   # …or for .dump archives:
   crbn restore /path/to/postgres_YYYYMMDD.dump
   ```

   It prompts before replacing the database. The stack must already be running (`crbn up`) — a restore rewrites the `auth` and `storage` schemas, which GoTrue and Storage build through their own migrations when those containers boot, so `crbn restore` refuses rather than restore into an uninitialized stack.

   To also get local admin access, pass your production email — your account is upgraded to Admin in the companies it already belongs to and the password is reset locally:

   ```bash
   crbn restore /path/to/backup.backup --admin-email you@example.com
   # Optional: set a custom local password (default: localpass)
   crbn restore /path/to/backup.backup --admin-email you@example.com --admin-password mypass
   ```

   Useful flags: `--no-scrub-emails` keeps real addresses (see the warning below), `--mode prod` restores exactly as-is without localizing config/webhooks/integrations, `--no-migrate` / `--no-regen` skip the trailing steps, `--yes` skips the prompt.

   > **Emails are scrubbed by default** — every address is rewritten to `@example.test` (your `--admin-email` is preserved so you can still log in). If you pass `--no-scrub-emails`, real production addresses will be present in the local DB; ensure local email sending is disabled or pointed at a sandbox (e.g. Mailpit) before triggering any email flows.
   >
   > **Note:** `storage.objects` is truncated by default, so a restore does not populate local file storage — kept rows would reference files that only exist in the source environment's backend. Pass `--keep-storage-objects` to retain the metadata (and the backup's buckets) anyway; downloads will still 404, but the rows are there for work that needs realistic storage volume.

The underlying script, `scripts/restore-database.sh`, can still be invoked directly — it takes the same options as environment variables (`SCRUB_EMAILS`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `RESTORE_MODE`), but note it defaults to **not** scrubbing emails and leaves the trailing `pnpm db:migrate` / `pnpm db:types` to you.

</details>

<br />

## Commands

| Command                            | Description                                                  |
| ---------------------------------- | ------------------------------------------------------------ |
| `pnpm dev`                         | Boot the stack and apps on localhost                         |
| `pnpm db:migrate:new <name>`       | Create a database migration                                  |
| `pnpm db:migrate`                  | Apply pending migrations                                     |
| `pnpm generate:types`              | Regenerate database types after a migration                  |
| `pnpm db:seed:dev -- --dataset <key>` | Seed a demo company                                       |
| `pnpm lint` / `pnpm test`          | oxlint lint / unit tests                                     |
| `pnpm exec turbo run typecheck --filter=<pkg>` | Typecheck one package                            |
| `pnpm --filter <pkg> <cmd>`        | Run a command in one workspace                               |

This project uses [oxlint](https://oxc.rs/docs/guide/usage/linter) for linting and [oxfmt](https://oxc.rs/docs/guide/usage/formatter) for formatting; install the [Oxc](https://marketplace.visualstudio.com/items?itemName=oxc.oxc-vscode) VS Code extension for lint and format-on-save.

<br />

## Security

**Found a vulnerability?** Please email [support@carbon.ms](mailto:support@carbon.ms) instead of opening a public issue. We respond within 3 business days and credit reporters once a fix ships. The full policy is in [SECURITY.md](.github/SECURITY.md).

Security is enforced by the database, not left to application code:

- **Tenant isolation in Postgres.** Every table is scoped to a company and guarded by row-level security, so a query can only see its own company's rows.
- **Granular permissions.** Role-based access per module and action for employees, customers and suppliers, applied the same way in the app, the API and MCP.
- **Scoped API keys.** Keys carry explicit permissions, are stored only as hashes and are rate limited per key.
- **Sign-in.** Passkeys, SSO, and enforced two-factor authentication on the Business plan.
- **Audit log.** A record of who changed what and when, on the Business plan.
- **Your perimeter.** Deploy in your VPC, on-prem or air-gapped to keep CUI inside infrastructure you control while supporting ITAR and CMMC requirements.

<br />

## Contributing

We welcome contributions of all sizes. Read [CONTRIBUTING.md](.github/CONTRIBUTING.md) to get started, and say hi in [Discord](https://discord.gg/yGUJWhNqzy). Good first issues are labelled [`good first issue`](https://github.com/crbnos/carbon/labels/good%20first%20issue).

<a href="https://github.com/crbnos/carbon/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=crbnos/carbon&max=100" alt="Contributors" />
</a>

### Star history

<a href="https://star-history.com/#crbnos/carbon&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=crbnos/carbon&type=Date&theme=dark" />
    <img alt="Star history chart" src="https://api.star-history.com/svg?repos=crbnos/carbon&type=Date" />
  </picture>
</a>

<br />

## License

Carbon is open core. Everything in this repository is licensed under [AGPLv3](LICENSE), except the Enterprise files (`packages/ee` and any file whose name contains `.ee.`), which are under the [Carbon Commercial License](packages/ee/LICENSE). See [Licensing](https://docs.carbon.ms/docs/platform/licensing) for what that means in practice.

<br />

<div align="center">
  <sub>
    Built by the <a href="https://carbon.ms">Carbon</a> team ·
    <a href="https://discord.gg/yGUJWhNqzy">Join the Discord</a>
  </sub>
</div>
