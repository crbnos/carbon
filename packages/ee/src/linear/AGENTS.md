# Linear Integration

The Linear client (GraphQL, a personal API key), its settings, its routes and its inbound webhook. What a link syncs, and how, is the shared engine in `packages/ee/src/issue-sync/AGENTS.md`.

## The rules are the test titles

```bash
# The status map
cd packages/ee && pnpm exec vitest list src/linear
# The signed webhook, against a real database (the "Linear" block)
cd tests && pnpm exec vitest list integration/integrations/webhooks
# The engine the job calls
cd packages/ee && pnpm exec vitest list src/issue-sync
```

## Rules no test proves yet

- `getUsers` with no email and no id returns no one. An unfiltered query returns every user of the Linear workspace.
- A status push takes the team's lowest-position state of the wanted type (`getWorkflowState`). States belong to a team.
- A signed delivery more than 60 seconds old is refused (`LINEAR_WEBHOOK_TOLERANCE_MS`).
- The settings save's "a credential is required" check ignores the signing secret, so a secret alone never installs Linear (`WEBHOOK_SIGNING_SECRET_KEY` in `apps/erp/app/routes/x+/settings+/integrations.$id.tsx`).
- The API key must start with `lin_api` (`packages/ee/src/linear/config.tsx`).

## Where to start reading

- The client: `getLinearClient` (`packages/ee/src/linear/lib/client.ts`).
- The settings and the setup instructions: `packages/ee/src/linear/config.tsx`.
- The webhook route: `apps/erp/app/routes/api+/webhook.linear.$companyId.ts`, then `verifyLinearWebhook`.
- The inbound job: `packages/jobs/src/inngest/functions/integrations/linear.ts`.
- The link operations: `createLinearIssue`, `linkLinearIssue`, `unlinkLinearIssue` (`apps/erp/app/modules/shared/shared.server.ts`).

## Domain terms

- API key — a Linear personal key, sent as the raw `Authorization` header. It and the signing secret are vaulted (`SECRET_KEYS`), never kept in `companyIntegration.metadata`. An empty field keeps the stored value, so a secret cannot be cleared from the form.
- Workflow state type — triage, backlog, unstarted, started, completed, canceled or duplicate (`LinearWorkStateType`). Carbon syncs the type, never a team's own state.
- Attachment — the Carbon back-link on an issue.
- Email case — Linear keeps an email in the case the user typed, so employees are matched on it and its lower case (`getCompanyEmployees`, `packages/ee/src/linear/lib/service.ts`).
- Markdown — Linear's description format. `TiptapText` reads it into a Tiptap document and writes it back.

## Never

- Require a webhook signature. The webhook is made by hand in Linear, so an install without a secret must keep syncing; it logs a warning instead.
- Treat an unreadable vault as "no secret". The route returns 500: the two are indistinguishable, so it fails closed.
- Select employees without `user!inner(email)`: without `!inner`, PostgREST filters only the embed and returns every employee.
- Trust a webhook payload's fields. It carries the issue id and the assignee id only; the job reads the issue from Linear.

## How it connects

- issue sync — `applyIssue`, `unlinkDeletedIssue` and the push live in the engine; see `packages/ee/src/issue-sync/AGENTS.md`.
- people — an issue's assignee matches a Carbon employee by email (`getCompanyEmployees`, `resolveInboundAssignee`).
- webhook signatures — `verifyHmacSha256Signature` is shared with Jira and Ramp.
- ERP UI — `apps/erp/app/components/ActionTasks/Linear/`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `.ai/specs/implemented/2026-10-17-issue-tracker-sync.md`
- Sibling: `packages/ee/src/jira/AGENTS.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/linear-integration.md`, which loads for those files and points here.
