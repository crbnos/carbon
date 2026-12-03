---
name: root-cause
description: "Use to find why a bug, test failure or odd behavior happens before any fix, also when reading can't prove the cause (runtime state, ordering, caching, concurrency): reads code, logs temporarily if needed, writes a brief."
---

<!-- Workflow pattern inspired by Open Mercato (MIT License)
     https://github.com/open-mercato/open-mercato
     Copyright (c) 2025-2026 Open Mercato contributors -->

# root-cause — read-only bug analysis

You are performing **read-only** analysis: no file edits, no branches, no commands that mutate state. Exception: the Runtime path below adds temporary instrumentation, then removes it. Output is a brief that a human or `/fix` acts on.

The iron rule: **no fix without a root cause.** A fix proposed before the cause is understood is a guess, and guesses create new bugs. Symptom patches are failure even when they make the error disappear.

**Announce at start:** "Using the root-cause skill — read-only analysis of this bug."

## Step 0: Load context

1. The bug report — full description, repro steps, linked threads/issues.
2. The affected area's test titles (`vitest list`) — they state its rules.
3. Root `AGENTS.md` Task Router → the matching `.claude/rules/` guides.
4. The affected module/package `AGENTS.md`.

## Step 1: Establish the facts

1. **Read the error completely** — full stack trace, message, HTTP status, file and line numbers. The error text often contains the answer.
2. **Reproduce or trace.** State the exact repro steps. If you cannot reproduce even mentally, gather more data — do not guess.
3. **Check recent changes**: `git log --oneline -20 -- <affected paths>` and the branch diff. Most bugs live in what changed last.
4. **Trace the data flow** from entry point to origin: route → loader/action → service function → query → response. Note every transformation. Follow the bad value **backward** to where it is first wrong — fix at the source, not where the symptom surfaces (see `references/root-cause-tracing.md`).
5. **Check the schema**: read the _newest_ relevant migrations (order by timestamp) and generated types. Column names and constraints must match what the code assumes.

## Step 2: Carbon-specific failure modes

Check each of these before inventing exotic theories:

| Check | What to look for |
| --- | --- |
| companyId scoping | A query missing `companyId` filtering → cross-tenant leak or empty results |
| Stale generated types | Code references columns from a new migration but `pnpm run generate:types` wasn't run — typecheck greens lie |
| RLS policy gaps | New table/column without policies; check the table's migrations |
| Permission page ids | A page id (`sales.quotes`) passed to `authorize()` or `permissions.has()` is also stored in `permission.page`: a rename orphans stored grants (see `BACKWARD_COMPATIBILITY.md`) |
| Service signature drift | Caller args don't match the service function's current signature |
| Migration ordering | A migration backdated older than deployed ones applies out of order on remotes |
| Form submission | `ValidatedForm` only submits on a native submit with a `submitter`; react-aria number/date fields commit hidden inputs on **blur** (see `/test` for details) |
| Import staleness | Import from a moved path with no re-export bridge |

## Step 3: One hypothesis at a time

1. Form a **single** specific hypothesis: "X in file Y causes the bug because Z."
2. Verify it against the code you can read. If the code contradicts it, discard it — don't force-fit.
3. Distinguish cause from symptom: a UI `TypeError` may originate three layers down. Keep tracing until you reach the origin.
4. **Three-strikes rule:** if 3 hypotheses have failed, the problem is likely architectural (shared state, coupling, a wrong pattern) — STOP, write up what you ruled out, and surface the architectural question to the human instead of producing hypothesis #4.

## Step 4: Confidence

| Level | Meaning |
| --- | --- |
| HIGH | Cause identified with code evidence; fix path obvious |
| MEDIUM | Strong code-supported hypothesis; runtime confirmation would help |
| LOW | Multiple plausible causes or the bug appears runtime/environment-dependent |

If MEDIUM or LOW **and** the bug involves runtime state, ordering, caching, concurrency, or manual reproduction → follow the **Runtime path** below (temporary JSONL instrumentation) instead of guessing. Never present a guess as a finding.

## Runtime path: when reading cannot prove the cause

When you can't see the failure by reading code, **make the runtime tell you**. Add temporary append-only JSONL logging along the real code path, reproduce the real issue once, read the log chronologically, and only then fix. Never make a second speculative fix without new runtime evidence.

It may only add temporary logging (below) and run the app; R5 removes the logging.

**Announce on switching:** "Switching to the runtime path — instrumenting it to observe the failure."

### R1: State the uncertainty

Write down: what you believe, what you can't verify statically, and the exact runtime path that must be observed (route → service → query, posting, job).

### R2: Add temporary unconditional instrumentation

- **Unconditional** — never gated behind an env var, debug flag, or log level. If reproduction requires remembering to set a flag, it will silently not fire.
- **Append-only JSONL**, one JSON object per line, to a file in the process's working directory.
- Log **boundaries and decisions**, not every line: function entry/exit, branch decisions with the data that caused them, state before/after mutation, async ordering markers, caught errors, return-value shapes.
- Log **shapes, not payloads**: ids, keys, counts, statuses. Never log tokens, auth headers, cookies, or full user content.

```ts
import { appendFileSync } from "node:fs";
import { join } from "node:path";

function debugBug(event: string, data: Record<string, unknown> = {}) {
  appendFileSync(
    join(process.cwd(), "debug-difficult-bug.jsonl"),
    `${JSON.stringify({ ts: new Date().toISOString(), event, ...data })}\n`
  );
}

debugBug("service.beforeUpdate", { id, companyId, status: row.status });
```

**Carbon multi-process note.** The ERP and MES dev servers and the Inngest handlers run as separate processes with different working directories; postings (the ERP modules' service files) run in the ERP process, also when the MES calls them (over HTTP, `erpPosting`). Log `process.cwd()` + a process role once at startup, or use distinct filenames (`debug-erp.jsonl`, `debug-jobs.jsonl`). The Docker `edge-runtime` container only hosts the `embedding` edge function; there, `console.error` JSON lines (visible in container logs) stand in for a file.

### R3: Reproduce the real issue once

- Prefer reproducing yourself: boot the stack (`crbn up` if not already running), authenticate with `/auth`, and drive the exact failing flow with `agent-browser` (the `/test` skill documents Carbon's form gotchas — `requestSubmit`, react-aria blur).
- If only the user can reproduce (their data, their environment), tell them exactly: "I added temporary logging. Reproduce the issue once, then point me at `<cwd>/debug-difficult-bug.jsonl`."

### R4: Read the log BEFORE fixing

Read chronologically and answer, in writing:

1. Did the instrumented path actually run?
2. What was the expected sequence of events?
3. What was the actual sequence?
4. What is the **first** point where state/order/branch diverges from expectation?

That first divergence is the root cause candidate. Feed it into the brief (Step 5) — then implement via `/fix`, whose failing regression test must assert the _actual_ divergence you observed, not your earlier assumption.

### R5: Clean up — mandatory

- Remove every temporary log call, helper, and import.
- Delete generated `.jsonl` files.
- Check the final diff explicitly for leftovers: `git diff | grep -n "debugBug\|debug-difficult\|\.jsonl"` → expect no hits.

The final diff contains only the fix and its tests. The runtime path is done when:

- [ ] The first divergence point is identified from log evidence (quote the lines)
- [ ] The fix landed via `/fix` with a red→green regression test asserting that behavior
- [ ] Reproduction of the original flow now passes
- [ ] Zero instrumentation remnants in the diff

## Step 5: Output the brief

Produce exactly this structure (~400 words max):

```markdown
## Root-Cause Brief

**Bug:** <one line>
**Summary:** <2–3 sentences: symptom and observable impact>
**Root cause:** <why it happens, citing file:line>
**Confidence:** HIGH | MEDIUM | LOW
<if not HIGH: what is uncertain and what would resolve it — e.g. "instrument via the Runtime path">

**Files to change:**

- `path/to/file.ts` — <what and why>

**Approach:**

1. <step>

**Risks:**

- <e.g. "signature change affects 3 callers">

**BC impact:** <NONE | contracts touched, per BACKWARD_COMPATIBILITY.md>
```

## Guardrails

- **Read-only.** No edits, no `git` writes, no migrations, no DB commands. Exception: the Runtime path's temporary instrumentation (removed in R5).
- **No speculative fixes.** "Try this and see" is not a finding.
- **Stay scoped.** Analyze the reported bug only; note unrelated discoveries in one line at the end, don't chase them.
- **Cite evidence.** Every claim references a file, line, migration, or policy.

Red flags — thinking any of these means you're guessing, not analyzing; STOP:

- "it's probably X, let me suggest the fix" (no verified cause → no fix)
- "I'll propose two possible fixes and let them pick" (that's two guesses)
- "one more hypothesis" after three have failed (that's an architecture question now — surface it)
- "the error message is misleading, ignore it" (read it again; it usually isn't)

## References (read when the situation matches)

- `references/root-cause-tracing.md` — tracing a bad value backward through the call stack to its origin
- `references/defense-in-depth.md` — layering validation after the cause is found
- `references/condition-based-waiting.md` (+ `condition-based-waiting-example.ts`) — replacing arbitrary timeouts with condition polling in flaky async tests
- `references/find-polluter.sh` — bisecting which earlier test pollutes a failing test
