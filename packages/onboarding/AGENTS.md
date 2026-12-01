# @carbon/onboarding

The Implementation Hub: the plan a new company follows to go live. It holds
the template, the pure logic over it, the database reads and writes, and the
views.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

This package has no tests.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- What a company sees is the template with its saved state laid over it:
  exclusions, field values, custom rows and tier (`src/logic/visibility.ts`,
  `src/logic/overlay.ts`).
- Detected signals are never stored. They are laid over the manual state at
  read time (`detectImplementationSignals`).
- The store rebuilds from the loader's data on every revalidation. Only a
  check toggle is shown before the server answers (`createHubStore`).
- A hub row records the template it was enrolled with (`TEMPLATE_KEY`,
  `TEMPLATE_VERSION`).

## Where to start reading

- How the parts fit and the recipes to extend them:
  `packages/onboarding/EXTENDING.md`. Read it first.
- The template: `src/content/`.
- The logic: `src/logic/`.
- Reads and writes: `src/server.ts`.
- The store and its writes: `src/ui/state/hubStore.ts`, `useHubActions`.

## Domain terms

- **Template** — the blueprint in code, the same for every company.
- **Per-customer state** — what Carbon staff set for one company, stored in
  the database: exclusions, fill-in field values, custom rows, tier.
- **Tier** — self-serve, guided or enterprise (`Tier`). A step or gate can
  apply to some tiers only.
- **Check state** — whether a step is done, saved per company
  (`implementationCheckState`).
- **Signal** — a cheap probe of the company's data ("has a part") that marks a
  step as done without a click.
- **Derived status** — the status of an item the hub checks off itself, from
  other checklists. It is shown but cannot be ticked (`DerivedStatus`).
- **Server-driven store** — the loader is the source of truth. A view reads
  the store through hooks and takes no data props.

## Never

- Import `@carbon/onboarding/server` or the Supabase client from the root
  export or the UI. The root export is safe in the browser.
- Write a company's own steps into the template. Use the per-customer state.
- Write to the store from a view. Go through `useHubActions`.
- Change `TEMPLATE_KEY`, `TEMPLATE_VERSION`, the step order or the visibility
  logic without asking. Enrolled companies depend on them.
- Throw from a function in `src/server.ts`. Each answers data and error.

## How it connects

- **apps/erp** — the only importer. Its routes load the hub and post each
  write.
- **@carbon/database** — the tables `implementationHub`,
  `implementationCheckState`, `implementationFieldValue`, `implementationRow`.
- **@carbon/react** — the components the views are made of.
- Its strings are extracted into the ERP catalog (`lingui.config.js`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/onboarding
```

## Design records

- `packages/onboarding/EXTENDING.md`
