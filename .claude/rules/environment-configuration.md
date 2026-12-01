---
description: How environment variables are defined, validated, and consumed across Carbon apps and packages
paths:
  - "apps/*/app/root.tsx"
  - "apps/*/app/entry.*.tsx"
  - "packages/env/**"
  - "packages/auth/**"
  - ".env*"
  - "scripts/setup-env-files.ts"
---

# Environment configuration

Applies when you add, read or set an environment variable, or touch `.env`, `.env.local` or the app URLs.
The package itself (`getEnv`, validation, flags) is described in `packages/env/AGENTS.md`.

## Do

- Declare a variable once in `packages/env/src/schema.ts`: group, one-line description, `type`, `secret`,
  `browser`, `required`, `aliases`. The description there is the documentation; do not repeat it elsewhere.
- Read a variable through its exported constant from `@carbon/env`. `@carbon/auth` and `@carbon/config`
  re-export it.
- Rename a variable by keeping the old name as an alias, and the old export as a deprecated constant.
- Make a variable public in three steps: `browser: true` in the schema, return it from `getBrowserEnv()`
  (typecheck fails until you do), and add it to the `env` object of each app's root loader
  (`apps/erp/app/root.tsx`, `apps/mes/app/root.tsx`).
- Before you make a variable `required: "error"`, set it in every deployment: `sst.config.ts`,
  `packages/dev/src/env.ts`, `.env.example` and the Vercel projects
  (`packages/env/src/vercel-production.json`). Ask first.
- A managed (AWS) deployment value comes from `ci/src/deploy.ts` and is forwarded by `sst.config.ts`.
  A value that is not on the workspace row is forwarded from the deploying process's environment.
- Put only real secrets in `.env` (OAuth, Stripe, email, AI keys). `crbn up` writes ports, URLs, dev
  Supabase keys, Redis and Inngest settings to `.env.local`, which overrides `.env`.
- To keep a `.env` value over the generated one, end its line with `#force`. The key is then left out
  of `.env.local`.
- To add a key that `crbn up` copies from `.env` into `.env.local`, add it to `FROM_DOT_ENV`
  (`packages/dev/src/env.ts`).
- Build every server Supabase client on the public `SUPABASE_URL`; its `fetch` sends the call to
  `SUPABASE_INTERNAL_URL`. When the server itself fetches a signed link, pass the link through
  `internalSupabaseUrl`. Links handed to a user stay public.
- Keep OAuth `state` in the one signed cookie: `issueOAuthState` (pass the request, so other
  integrations' pending states survive) and `consumeOAuthState`, or `consumeOAuthStateByValue` for the
  shared workflow-piece callback. It is signed with `SESSION_SECRET`.
- Derive anything stable from `SESSION_SECRET` at run time, as `getVapidDetails` does. Rotating
  `SESSION_SECRET` rotates the push keys; browsers re-subscribe on their next visit.
- Build the SMTP transport on first send, never at import, so an instance with no mail settings boots
  (`packages/lib/src/email.server.ts`).
- A self-hosted or preview MES must set `ERP_URL`: MES posts to the ERP at `erpPostingUrl`, not at
  `getAppUrl()`, which on a preview is MES itself.
- Restart or redeploy after changing `MAINTENANCE_MODE`; it is read at start.

## Never

- Never read `process.env` in app or package code. The exceptions read their own variables: the
  OpenTelemetry SDK (`OTEL_*`) and Docker Compose.
- Never edit `.env.local` by hand. `crbn up` and `crbn migrate` rewrite it (`writeStackEnv`).
- Never put a dev port, URL, or a Supabase, Redis or Inngest dev value in `.env`.
- Never return a secret from `getBrowserEnv()`.
- Never add a per-integration OAuth state secret. The cookie covers every integration.
- Never generate the push key pair at build time. Images are published per commit, so it would rotate
  and ship the private key.
- Never delete a push subscription on a 401 or 403. Apple answers 403 for a token it refuses, so every
  Safari row would go.
- Never add `SAML_ENABLED` or `SAML_PRIVATE_KEY` to `@carbon/env`. They live in the root `.env` and reach
  GoTrue through Compose substitution (`GOTRUE_SAML_*`); `crbn up` and `crbn reload` preload the files first
  (`loadEnvFiles`).
- Never give the self-host stack a production `.env` with secrets. It uses Swarm secrets; see
  `.claude/rules/contrib-deploying-swarm.md`.

## Enforced by a check

- Every deployment sets each startup-required variable: `deployments-set-required-env`.

## Copy from

- A variable with an alias: `APP_URL` in `packages/env/src/schema.ts`.
- A public variable end to end: `RAMP_CLIENT_ID` (schema, `getBrowserEnv`, `apps/erp/app/root.tsx`,
  `ci/src/deploy.ts`, `sst.config.ts`).
- An OAuth start and callback: `apps/erp/app/routes/api+/integrations.$id.connect.ts` and
  `apps/erp/app/routes/api+/integrations.connections.callback.ts`.
- A server fetch of a signed link: `internalizeStorageUrl` in `packages/env/src/index.ts`.

## Terms

- **`.env`** — real secrets, gitignored; the template is `.env.example`. `scripts/setup-env-files.ts`
  symlinks it (and `.env.local`) into each app and into `packages/database`, `jobs` and `kv`.
- **`.env.local`** — generated per worktree. Vite and React Router load it over `.env`.
- **App URLs** — `getAppUrl()` and `getMESUrl()`. Production uses `ERP_URL` and `MES_URL`, falling back
  to the Carbon Cloud hosts by `CONTROLLED_ENVIRONMENT`. A preview derives from `APP_URL`
  (alias `VERCEL_URL`). Dev uses the URLs `crbn up` wrote, else `localhost`.
- **Maintenance mode** — `MAINTENANCE_MODE=true` makes `maintenanceMiddleware` answer every request with
  a 503; `/health` still answers 200.
- **System status** — `SYSTEM_STATUS_URL` is a JSON document (`systemStatusValidator`) the shell reads
  through `getSystemStatus` for an announcement. Unset means no request.
- **Feature flags source** — `CARBON_FLAGS_ENDPOINT`: an `https:` endpoint is shared through Redis; a
  `data:` URL, written by `ci/src/deploy.ts`, loads once. Unset means every flag is its default.

## See also

- `packages/env/AGENTS.md` — `getEnv`, validation, the browser guard, flags
- `packages/dev/AGENTS.md` — what `crbn up` writes
- `.claude/rules/authentication-system.md` — `AUTH_COOKIE_SUFFIX`, `BOT_PROTECTION`
- `.claude/rules/sst-deployment-infrastructure.md` — managed deployments
- `packages/logger/AGENTS.md` — tracing variables
