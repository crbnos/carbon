# @carbon/config

Shared build configuration: the Vitest preset, the TypeScript configs and the Tailwind theme. Its one runtime module, `machine.ts` (`@carbon/config/machine`), sizes worker pools. Nothing here is built.

## The rules are the test titles

```bash
cd packages/config && pnpm exec vitest list
```

Only the worker sizing in `machine.ts` has tests. A mistake elsewhere here shows as a failing typecheck or test in the packages that extend it.

## Rules no test proves yet

- The Vitest preset sets stub values for the Supabase, Redis, session and Inngest variables. None of the hosts answers, so a call a test forgot to stub goes nowhere.
- The preset finds only `src/**/*.test.ts` and `src/**/*.test.tsx`, and passes a package with no tests.
- The `carbon` Vitest environment sets the variables a test file names before any module loads (`setVariables`).

## Where to start reading

- The Vitest preset: `packages/config/vitest.mts`.
- The `carbon` test environment: `packages/config/environment.ts`.
- The TypeScript configs: `packages/config/tsconfig/`.
- The theme: `packages/config/tailwind/theme.css`.
- How many workers a run starts: `workersFor`, `getWorkerConcurrency` (`packages/config/machine.ts`).

## Domain terms

- Which tsconfig — `base.json` for a library, `react-library.json` for a React package, `app.json` for a React Router app, `nextjs.json` for the docs site.
- Preset — a package's `vitest.config.ts` exports `@carbon/config/vitest`. Node loads `vitest.mts` as it is.
- Shared workers — `shareWorkers(config, import.meta.dirname)` from `@carbon/config/vitest-shared` splits a package's test files in two projects as the config loads: files that mock, stub, spy or name their own environment run `isolated`, the rest `shared` (`isolate: false`). A new test file needs no list. A config split in projects ignores `vitest run --exclude`.
- Test environment — a test file that needs its own variables names them in a `@vitest-environment-options` comment and uses `@carbon/config/environment`. `@carbon/env` reads them as it loads.
- Theme — an app's CSS imports `@carbon/config/tailwind/theme.css`. It loads the plugins and the custom variants once for every app.
- Declaration for generated data — a large generated data file gets a declaration file, so TypeScript does not infer a type from its literals. `tool-metadata.d.json.ts` and `swagger-docs-schema.types.d.ts` are the models.

## Never

- Add runtime application code here.
- Repeat the Tailwind plugins in an app.
- Change the theme, the compiler options or the Vitest preset without asking. Each change reaches every app or package.

## How it connects

- Every package extends a tsconfig from here, and most export the Vitest preset.
- Apps and docs import the theme in their CSS.
- e2e and ee use the test environment (`tests/helpers/environment.ts`, `packages/ee/vitest.config.ts`).
- Runtime configuration is not here. It is `@carbon/env`.

## Typecheck

This package has no typecheck script. Check a change by typechecking a package that extends it:

```bash
pnpm exec turbo run typecheck --filter=@carbon/utils
```

## Design records

None.
