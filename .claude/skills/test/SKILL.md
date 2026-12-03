---
name: test
description: 'Use to "test this" or "verify in the browser" after /execute or /fix, to "smoke test" every core module after booting a stack, or when a page shows "Something went wrong": drives the Carbon dev server with agent-browser.'
---

# test — feature test through the real browser

Drive the running app through the changed flows like a user would, verify results, and turn a flow that must keep working into a browser test. A user-facing change that hasn't passed this (or an equivalent test) is not done.

**Announce at start:** "Using the test skill — browser-testing {feature/flows}." (sweep: "Using the test skill — sweeping the core modules.")

## Arguments

- Feature description: `/test creating a purchase order`
- GitHub issue: `/test #1234`
- Nothing: infer targets from the branch diff
- `/test smoke`, or "smoke test" after booting a stack or a wide change: skip Steps 1–7 and run [Sweep every core module](#sweep-every-core-module) instead.

## Step 1: See what a test already does

```bash
ls tests/e2e/*/*.e2e.ts tests/e2e/records/*/*.ts
```

A browser test covers the flow → run it (`pnpm --filter @carbon/tests e2e <module>`), and drive by hand only what it does not check. Its record shows how the page is reached.

A flow with no test may have notes in `.ai/playbooks/`. They are old: believe the page, not the notes, and never report a step as passed because they say so.

## Step 2: Decide what to test

- Feature given → that's the target.
- Issue given → `gh issue view <number> --json title,body`.
- Nothing given → read the diff:

```bash
git diff $(git merge-base origin/main HEAD) --stat
git log --oneline $(git merge-base origin/main HEAD)..HEAD
```

Testable signals: new/changed routes under `routes/x+/` (user-facing pages), service changes under `modules/` (business logic), new migrations (schema → forms). Pick 1–3 concrete user workflows ("create a purchase order", "update a job's details").

## Step 3: Write the test plan

For each workflow, list the steps a user performs: **navigate → fill → submit → verify** (redirect, toast, record in list). Print the plan before executing so the user sees what you intend to do.

## Step 4: Login

Invoke `/auth`. If it fails, STOP and report.

Before the first step:

- Mail is really sent when `.env.local` has `RESEND_API_KEY` and no `SMTP_*`. Use records with no contact email, or the action that posts without emailing.
- Set `AGENT_BROWSER_SESSION` to a name of your own: the default session is shared, and another agent can move its page under you.
- A button that does nothing on a page opened by URL: the page may not be hydrated (no `__react*` key on the button). Reload and wait.
- `agent-browser eval` takes no top-level `await`: return the promise. `agent-browser screenshot` needs an absolute path.
- The demo data's "ITAR spacecraft" rule opens a "Rule Violation" dialog on sales lines and invoices until the customer has a US ship-to location.

## Step 5: Execute each test

Read `ERP_URL` from `.env.local`, then per workflow:

### 5a. Navigate

```bash
agent-browser open ${ERP_URL}/<route> && agent-browser wait --load networkidle && agent-browser snapshot -i
```

### 5b. Interact — Carbon form rules (these are load-bearing)

**Text inputs:**

```bash
agent-browser fill @eN "value"
```

**Combobox/select fields** (Carbon uses custom comboboxes):

```bash
agent-browser click @eN     # open the dropdown
agent-browser snapshot -i   # find option refs
agent-browser click @eM     # pick the option — this updates React state reliably
```

**Number / currency / date fields (react-aria) — fill, then BLUR.** These render a visible formatted input plus a hidden input that carries the form value; the hidden input commits **on blur**, not per keystroke:

```bash
agent-browser fill @eN "300"   # visible field
agent-browser click @eM        # click any other field to blur → commits the hidden input
agent-browser eval "document.querySelector('input[name=amount]').value"   # verify => "300"
```

`agent-browser type` often does NOT reach these fields — always `fill` + blur.

**Submit — `requestSubmit`, never a click.** Carbon forms are `@carbon/form` `ValidatedForm`; the submit handler only runs on a native `submit` event carrying a `submitter` — a plain click on Save does nothing (silently):

```bash
agent-browser eval "(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.type==='submit'&&x.textContent.trim()==='Save');const f=b.closest('form');f.requestSubmit(b);return 'submitted'})()"
agent-browser wait --load networkidle
agent-browser snapshot -i
```

Adjust the button text (`Save`/`Create`/`Submit`) to the form. For **drawer forms** (child routes as overlays), `requestSubmit` the drawer's own form, not the parent page's.

> A submit that "does nothing" is almost always: (a) you clicked instead of `requestSubmit`-ing, or (b) a react-aria field's hidden input never committed (you didn't blur). Verify hidden inputs before blaming the form.

### 5c. Verify the result

Success: redirect to a detail page / URL change, success toast, record visible in the list. Failure: validation errors, error toast, "Something went wrong", no change. On failure → capture it per [Broken page](#broken-page-capture-and-continue), then continue with the remaining tests.

### 5d. Record

**PASS** (submitted, expected result verified) · **FAIL** (error/unexpected) · **SKIP** (prerequisite missing — e.g. no suppliers seeded; say what's missing).

## Step 6: Keep what is worth keeping (after every PASS)

1. **The flow must keep working** and answers the three questions in `.claude/rules/testing.md` → write a browser test in `tests/e2e` (`packages/testing/AGENTS.md`), run it, and delete the playbook it replaces. What Postgres alone decides is a database test instead. If the request did not ask for tests, name the flow in the report and ask.
2. **Anything worth knowing about the page** (the data it needs, a field that behaves oddly, why a step is there) → a comment in that test or its record, where a change to the page makes it fail.
3. **Nothing else is kept.** Never write the steps down in a file of their own. The evidence of this run goes in the run log and the PR.

A bug you meet is fixed or filed, never written down as a known failure.

## Step 7: Report, then cleanup

| # | Test | Status | Notes |
| --- | --- | --- | --- |
| 1 | Create purchase order | PASS | PO-000123 created, redirected to detail |
| 2 | Create job | FAIL | "Location is required" — capture: .ai/scratch/e2e/… |

Include the [Broken page](#broken-page-capture-and-continue) capture paths for failures. Then `agent-browser close`.

## Sweep every core module

Breadth, not depth: it checks every core module renders, so it catches broken routes and crashed loaders, not logic bugs. Needs a stack from `crbn up` (it seeds the test user and `DEV_BYPASS_EMAIL`).

1. Invoke `/auth`. If it fails, STOP and report — everything below needs auth.
2. Read `ERP_URL` from `.env.local`. For each route below:

```bash
agent-browser open ${ERP_URL}<path> && agent-browser wait --load networkidle && agent-browser snapshot -i
```

| Module     | Path                   |
| ---------- | ---------------------- |
| Dashboard  | `/x`                   |
| Sales      | `/x/sales/orders`      |
| Purchasing | `/x/purchasing/orders` |
| Inventory  | `/x/inventory`         |
| Items      | `/x/items/parts`       |
| Accounting | `/x/accounting/charts` |
| People     | `/x/people/employee`   |
| Resources  | `/x/resources`         |
| Production | `/x/production`        |
| Settings   | `/x/settings/company`  |

A module **passes** if the snapshot shows real content (table, cards, headings) and no error text. It **fails** on a blank page, an error message, or a failed load. On failure: capture it per [Broken page](#broken-page-capture-and-continue), then continue to the next module — never abort the sweep for one failure.

3. Report, then `agent-browser close`:

| Module | Status    | Notes                           |
| ------ | --------- | ------------------------------- |
| Login  | PASS/FAIL |                                 |
| Sales  | PASS/FAIL | {error capture paths if failed} |
| …      |           |                                 |

## Broken page: capture and continue

Run this when any `agent-browser snapshot` shows a "Something went wrong" heading, "Authentication Error" or similar, a blank page or unexpected redirect, or any content indicating the page failed to render. It never stops the run by itself.

Slug: `CARBON_WORKTREE` from `.env.local` if present, otherwise the current branch name:

```bash
SLUG=$(grep '^CARBON_WORKTREE' .env.local | cut -d= -f2)
[ -z "$SLUG" ] && SLUG=$(git branch --show-current | tr '/' '-')
```

Save both artifacts to `.ai/scratch/e2e/` — it is gitignored (`.ai/scratch/` in `.gitignore`). Never save captures under `docs/` (that's the documentation app, and it is tracked).

```bash
mkdir -p .ai/scratch/e2e/${SLUG}
STAMP=$(date +%Y%m%d-%H%M%S)
agent-browser screenshot .ai/scratch/e2e/${SLUG}/${module}-${STAMP}.png
agent-browser snapshot -i > .ai/scratch/e2e/${SLUG}/${module}-${STAMP}.txt
```

`${module}` = a short name for the route/feature under test (e.g. `accounting`). The `.txt` snapshot lets you debug element structure without reopening a browser. This writes `.ai/scratch/e2e/{slug}/{module}-{timestamp}.png` (screenshot) and `.ai/scratch/e2e/{slug}/{module}-{timestamp}.txt` (element snapshot).

Log both file paths and **continue** — the run decides whether to abort. Include the paths in the final report so a human can open them.

## Failure handling

- Page won't load → [Broken page](#broken-page-capture-and-continue), move on.
- Field not findable → snapshot, note it, move on.
- Missing prerequisite data → SKIP with explanation.
- Never abort the whole run for one failure — finish all planned tests.
