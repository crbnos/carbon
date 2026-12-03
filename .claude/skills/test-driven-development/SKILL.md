---
name: test-driven-development
description: 'Use to build a feature or fix test-first (TDD, "red-green-refactor") with vitest, or before adding or changing a committed test: agree the seams, run the red→green loop, keep only tests that earn it.'
---

# test-driven-development — prove first, commit only what earns it

Two separate things happen in this loop, and confusing them is how the repo filled up with tests that only confirmed their own change:

1. **Proof.** Before you trust a change, see a check fail without it and pass with it. Always.
2. **Regression guard.** A test committed to the repo, run on every change forever. Only when it passes the three questions in `.claude/rules/testing.md` (which bug turns it red, what seam, where the expected values come from).

Every guard is a proof. Most proofs are not guards. A proof that is not a guard lives in your scratchpad or the run log, never in the repo.

Read `.claude/rules/testing.md` before writing a test that will be committed: it is the house style (pure cores tested by value, fixture builders with overrides, `it.each` tables, behaviour-sentence names, mocks only at the network / clock / filesystem).

## Before the loop: agree the seams

List the behaviours you will prove, one sentence each, with the seam each is tested at (a home from `testing.md` → "Where a check lives"). Confirm the list with the user before the first test: "Which behaviours matter most, and at which seam should each be tested?" No test is written at a seam the user has not confirmed. You cannot test everything; agreeing up front puts the effort on critical paths and complex logic instead of every edge case.

With no user to ask (an unattended run), put the list in your report or the PR body and follow it.

Name behaviours in the domain's words: the terms in `docs/content/src/glossary/terms.ts`.

## The loop

Each cycle is one vertical slice: one behaviour, one test, the least code that passes it. Finish the cycle before you start the next one; let what it taught you shape the next test.

### 1. RED — one failing check

One behaviour, named as a sentence (`"rejects a receipt line with zero quantity"`). Decide the home first (rule → "Where a check lives"): pure core, database test, conformance check, browser test, or scratch.

```bash
pnpm --filter <pkg> exec vitest run <path/to/file.test.ts>
# Expected: FAIL — an assertion about the missing behaviour
```

- Fails on the assertion → go on.
- **Passes** → it tests behaviour that already exists. Rewrite it.
- **Errors** (import, type, syntax) → fix until it fails for the right reason.
- vitest runs with `passWithNoTests: true`: a green run that collected **0 tests** proves nothing. Read the count.

If the logic you need to prove is buried in glue (load → decide → write), extract the decision into a pure function first and prove that. Don't mock our own modules to reach it.

### 2. GREEN — the least code that passes

No extra options, no speculative parameters, nothing the check doesn't demand. Then run the package:

```bash
pnpm --filter <pkg> exec vitest run <path/to/file.test.ts>
pnpm --filter <pkg> test
```

Check fails → fix the code, not the check. Another test fails → fix it now.

### 3. KEEP OR SCRATCH

Ask the three questions. Then:

- **Keep**: tidy it to the house style. Fold it into the existing file's fixture builder or `it.each` table rather than appending a near-duplicate.
- **Scratch**: move it out of the repo (scratchpad, or quote it in the run log), and say in the commit message how the change was proven.

Typical scratch proofs: a wiring fix between two of our modules, "this function is now called with X", a regex showing a migration contains a clause, a test that the new constant has the new value.

### 4. Typecheck

```bash
pnpm exec turbo run typecheck --filter=<pkg>
```

The repo uses `noUncheckedIndexedAccess`: indexed access in assertions needs `rows[0]?.id`, which only typecheck surfaces.

### Refactoring is not part of the loop

Refactor after the last cycle, with the suite green, as its own step. A test that breaks on a refactor that kept behaviour was at the wrong seam (`testing.md` → Do).

## Anti-patterns

- **Horizontal slicing**: all the tests first, then all the code. Bulk tests check imagined behaviour, test the shape of things instead of what callers see, and lock in a test structure before you understand the implementation. Work one slice at a time.
- **Implementation-coupled**: the test breaks on a refactor that kept behaviour, because it mocks our own modules, asserts calls between them, or checks a private helper. Rules: `testing.md` → Mocks and Never.
- **Tautological**: the expected value is recomputed the way the code computes it, so the test passes by construction and can never disagree with the code. Rules: `testing.md` question 3.

## Done when

- [ ] The behaviours and their seams were agreed before the first test
- [ ] Each new behaviour was proven by a check you watched fail, for the right reason
- [ ] Every committed test passes the three questions; the rest are scratch
- [ ] `pnpm --filter <pkg> test` green with a non-zero test count
- [ ] `pnpm exec turbo run typecheck --filter=<pkg>` green

Parts adapted from mattpocock/skills (`tdd`, MIT).
