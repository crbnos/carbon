# Code quality gates

Five practices the repo allows today and should not: misplaced module files, weak unit tests, tests of the wrong kind, AI-style code the linter does not catch, and comments that are not TSDoc. Each gets a check, and every existing case is fixed. This file is deleted before the PR is ready.

## PR 1: checks, and every existing case fixed

Counts are from `main` at 55360bc5dd.

| Item | Existing | Fix | Check |
| --- | --- | --- | --- |
| Top-level files in an ERP module beyond the module files | 54 in 13 modules | Move each (placement rules below) | `module-shape` fails any new one |
| Weak assertion (`toBeDefined()`, `toBeTruthy()`, `toBe(true)` on a non-boolean) | 278 | Assert the real value | new `test-weak-assertion` |
| Unit test beside code that opens a database client | 8 files to review | Move to `tests/integration`, or extract a pure function | new `unit-test-no-database` |
| Test file with no `expect` | 4 | Fix or delete | same check as weak assertions |
| `//` comment directly above an export | 1,530 | Convert to TSDoc | new `export-comment-tsdoc` |

Rules written: a comments section in `.claude/rules/coding-conventions.md`, a "which test, where" table in `.claude/skills/test-driven-development/SKILL.md`.

### Where a misplaced file goes

Decide per file, first rule that fits:

1. Zod validators and the types derived from them: `<module>.models.ts`; plain shared types: `types.ts`.
2. A pure function a component calls: `<module>.utils.ts`.
3. A server-only building block of this module, under about 300 lines: `<module>.service.ts`.
4. Pure decision logic (no database) that is large, or used by more than one module or app: the package that owns the domain (`@carbon/database/<area>`, `@carbon/planning`), with its tests beside it.
5. Static data: keep it as data in the package or module that reads it, named for what it holds.

Every move keeps behaviour: imports updated, tests moved with the code.

## Later PRs: Cloudflare's oxlint preset, rule by rule

`@cloudflare/oxlint-config` 0.2.0 reports 81,755 problems in 6,730 files across 113 rules.

1. Adopt the preset. Rules that contradict the repo stay off with the reason (`typescript/only-throw-error`: routes throw `redirect()`; `import/no-namespace`: `module-files.md` requires `import * as service`). Every rule with no hits is on.
2. One PR per rule, with its fixes, promise rules first (`no-floating-promises` 1,170, `no-misused-promises` 568), then the unsafe-type rules.
3. The style rules with tens of thousands of hits (`curly`, `array-type`) only if chosen, since each rewrites thousands of files.

## Verify

- `pnpm --filter @carbon/checks exec vitest run`, the `erp` typecheck, the unit tests of every package touched, `pnpm exec oxfmt --check`.
