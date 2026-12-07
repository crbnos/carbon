# @carbon/implementation-hub

Implementation Hub 2.0: one onboarding page per person, defined card by card by Carbon staff (`implementationMember`), beside Implementation Hub 1.0 (`@carbon/onboarding`) and behind the `implementation-hub-2` flag. The package holds the content, the pure logic, the server reads and writes, and the views; the ERP's `x+/implementation+/` routes serve it.

## The rules are the test titles

```bash
# Access, versions, pages, page edits, files, questions, priority set, board,
# the write path's refusals, content consistency
cd packages/implementation-hub && pnpm exec vitest list src/logic src/content src/apply-mutation
# Which version a company gets
cd apps/erp && pnpm exec vitest list app/modules/shared/shared.models
```

## Rules no test proves yet

- A company on Implementation Hub 1.0 keeps exactly the hub it had: `packages/onboarding` and `x+/get-started+/` are unchanged except the two-line notice in `x+/get-started+/_layout.tsx`.
- The layout loader strips staff-only detail (row and tick provenance, a customization's type of work, estimate and served requirement) before anyone but Carbon staff gets the data (`rowsForCustomer`, `checkStatesForCustomer`). RLS still lets any employee read the tables through the API, as for 1.0.
- An enrolment onto 2.0 emails no one; an enrolment onto 1.0 emails the company's admins.
- A page's files sit in the company bucket under `<companyId>/implementation/<userId>/` and are readable by any employee through the API, like every company file. Nothing scans them for viruses.

## Where to start reading

- Versions, access, the write path and evidence: `packages/implementation-hub/docs/versions-and-access.md`.
- A person's page, its table, card fields, files and the staff editor: `packages/implementation-hub/docs/pages.md`.
- The priority set questionnaire: `packages/implementation-hub/docs/priority-set.md`.
- How the parts fit and the recipes to extend them: `packages/implementation-hub/EXTENDING.md`.
- The version decision: `usesImplementationHub2` (`apps/erp/app/modules/shared/shared.models.ts`); who opens 2.0: `hubAccess` (`src/logic/access.ts`).
- Every write: `applyHubMutation` and its pure gate `refusalFor` (`src/apply-mutation.ts`), called by the ERP's `x+/implementation+/state.tsx`.
- A page: `resolveMemberPage`, `checkMemberPage` (`src/logic/page.ts`); edits: `src/logic/page-edit.ts`; views: `MemberPageView`, `MemberPageEditor`.

## Domain terms

- Implementation Hub 1.0 — the 18 pages and sidebar at `/x/get-started` (`@carbon/onboarding`). Implementation Hub 2.0 — this package, at `/x/implementation`.
- Hub version — `implementationHub.hubVersion` (`1.0` default, `2.0`). A company gets 2.0 only with the flag on for it and the version 2.0; anything else gets 1.0 with its pages kept.
- Page file — a person's page as JSON (`memberPageValidator`, `src/models.ts`): cards that place hub items or custom to-dos. A person with no page does not see Implementation Hub 2.0.
- Card type — To-do, Question, Decision or Learn (`PAGE_CARD_TYPE`).
- Carbon staff — an internal email (`isInternalEmail`). Staff tailor the hub; customers work it.
- Priority set — which of 67 features a company needs in category 0 (before go-live) to 3, answered by the one person whose page holds its card (`computePrioritySet`).
- Evidence — setup counts shown to Carbon staff beside a card (`getSetupCounts`); evidence never completes a step.

## Never

- Import `@carbon/onboarding` from this package, or change Implementation Hub 1.0 to serve 2.0.
- Import `@carbon/implementation-hub/server` or the Supabase client from the root export or the UI. The root export is safe in the browser.
- Write a hub table outside `applyHubMutation`. Its refusals are the only rule a customer's write meets beyond RLS.
- Let a 1.0 company's write reach a table 1.0 reads before it is on 2.0 (`changesImplementationHub1`).
- Change `TEMPLATE_KEY`, `TEMPLATE_VERSION` or a stored key (`FEATURE_CARDS`, priority set feature keys, state keys) without asking. Saved answers depend on them.
- Throw from a function in `src/server.ts`. Each answers data and error.

## How it connects

- apps/erp — the routes `x+/implementation+/`, the app shell's nav item and home card (`useImplementationNavItem.tsx`), and the staff-only service functions `enrollImplementationHubAsStaff` and `setImplementationHubVersion` (`shared.server.ts`).
- @carbon/env — the `implementation-hub-2` flag, read with the company alone.
- @carbon/database — `implementationHub`, `implementationCheckState`, `implementationFieldValue`, `implementationRow`, `implementationAssignment`, `implementationMember`, `implementationFile`.
- @carbon/react — `ChoiceCardGroup`, `MultiChoiceCardGroup` and the other components the views use.
- Its strings are extracted into the ERP catalog (`lingui.config.js`). Tests alias the Lingui macro to `test/lingui-macro.ts`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/implementation-hub
```

## Design records

- `packages/implementation-hub/EXTENDING.md`
