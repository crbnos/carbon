# @carbon/env

The one place environment variables are declared, checked and read. It keeps
server secrets out of the browser, and it holds the feature flags.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/env && pnpm exec vitest list
```

- No test in `e2e/database/` covers this package. Tests there only read its
  constants.
- Which deployments set each required variable is a check:
  `ci/checks/src/conformance/drift/deployments-set-required-env.ts`.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- `getAppUrl` and `getMESUrl` decide every link from one app to the other.
- `isAuthProviderEnabled` reads the comma list in `AUTH_PROVIDERS`.
- `isPushConfigured` is the only switch for browser push.
- `getEnv` reads a variable's own name first, then its aliases.

## Where to start reading

- Declaring a variable: `schema` in `src/schema.ts`.
- The startup report: `validateEnv`, `formatReport` in `src/validate.ts`.
- Reading a value: `getEnv` and the constants in `src/index.ts`.
- What the browser gets: `getBrowserEnv`.
- Flags: `FLAGS` in `src/flags.ts`, then `initFlags` and `flags` in
  `src/flags.server.ts`.

## Domain terms

- **Module load** — the server validates once, when `src/index.ts` is first
  imported. Vitest and a script with `SKIP_ENV_VALIDATION` set are not checked.
- **Required "error" / "warn"** — "error" stops startup. "warn" is printed and
  becomes an error in a later release.
- **Secret** — a `secret` variable reads as an empty string in the browser.
  That guard is in `getEnv` only: `getBrowserEnv` returns what you list in it.
- **Browser variable** — a `browser` variable must also be returned by
  `getBrowserEnv`. Typecheck fails until it is.
- **Alias** — the old name of a renamed variable. Keep the old export as a
  deprecated constant.
- **Internal Supabase URL** — `SUPABASE_INTERNAL_URL` is for requests the server
  itself makes. Links handed to a user stay on `SUPABASE_URL`. Move one with
  `internalSupabaseUrl`.
- **VAPID pair** — derived from `SESSION_SECRET`. Push has no variables of its
  own.
- **Flag default** — the safe value: what an instance does with no flags source.
  Flags are booleans. A key not in `FLAGS` is a type error.

## Never

- Read `process.env` in app or package code. Import the constant from here.
- Return a secret from `getBrowserEnv`.
- Import `@carbon/env/push.server` or `@carbon/env/flags.server` from code the
  browser loads. `@carbon/env/flags` is the browser-safe one.
- Read a flag with an OpenFeature client. Use `flags`, `evaluateBrowserFlags`
  or `useFeatureFlags`: they require `companyId` and take the default from
  `FLAGS`.
- Add a "error" variable, or change `getAppUrl`, without asking. Both change
  what every deployment needs.
- Add a browser variable to `getBrowserEnv` without adding it to the `env` object the root loader builds in
  `apps/erp/app/root.tsx` and `apps/mes/app/root.tsx`; `window.env` comes from that.

## How it connects

- **auth** — `packages/auth/src/config/env.ts` re-exports this package.
- **kv** — implements `FlagsStore` as `redisFlagsStore`. `@carbon/kv` depends
  on this package, so this package must never import it.
- **apps** — each `entry.server.tsx` calls `initFlags` once. Each root loader
  passes `getBrowserEnv` to the page.
- **locale** — reads the default language from `getBrowserEnv`.
- **config** — the Vitest preset sets stub values for the variables a test's
  imports read.
- It imports only `@carbon/logger` and `@carbon/utils`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/env
```

## Design records

- `.claude/rules/environment-configuration.md` — the files, the URLs, who
  writes `.env.local`.
- Flags: `.ai/specs/2026-10-28-feature-flags.md`
