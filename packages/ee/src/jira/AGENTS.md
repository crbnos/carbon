# Jira Integration

The Jira Cloud client (REST API v3, OAuth 2.0 3LO), its settings, its routes and
its inbound webhook. What a link syncs, and how, is the shared engine in
`packages/ee/src/issue-sync/AGENTS.md`.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# The signed webhook, against a real database (the "Jira" block)
cd e2e && pnpm exec vitest list database/integrations/webhooks
# The engine the job calls
cd packages/ee && pnpm exec vitest list src/issue-sync
```

`packages/ee/src/jira/` has no unit tests of its own.

Write a title as the rule ("syncs an unsigned delivery when no secret is
stored"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- An access token is refreshed when it is within 5 minutes of expiry, and the
  new credentials are saved (`getAuthHeaders`, `updateJiraCredentials`).
- The OAuth install takes the first site Jira returns
  (`getAccessibleResources` in
  `apps/erp/app/routes/api+/integrations.jira.oauth.ts`).
- The status category maps both ways: `mapJiraStatusToCarbonStatus`,
  `mapCarbonStatusToJiraCategory`.
- A status push to the category the issue is already in sends no transition
  (`pushToJira`).
- Unlinking removes Carbon's remote link, found by its application name or its
  `carbon-` global id prefix (`removeJiraBackLink`).

## Where to start reading

- The client: `JiraClient` (`packages/ee/src/jira/lib/client.ts`).
- The settings and the setup instructions: `packages/ee/src/jira/config.tsx`.
- The webhook route: `apps/erp/app/routes/api+/webhook.jira.$companyId.ts`, then
  `verifyJiraWebhook`.
- The inbound job: `jiraSyncFunction`
  (`packages/jobs/src/inngest/functions/integrations/jira.ts`).
- The link operations: `createJiraIssue`, `linkJiraIssue`, `unlinkJiraIssue`
  (`apps/erp/app/modules/shared/shared.server.ts`).

## Domain terms

- **ADF** — Atlassian Document Format, Jira's rich text. Carbon text is
  Tiptap JSON: `adfToTiptap`, `tiptapToAdf`.
- **Cloud id** — the Jira site's id. Every REST call goes to
  api.atlassian.com/ex/jira/<cloudId>. It is kept with the OAuth tokens in
  `companyIntegration.metadata`.
- **Status category** — `new`, `indeterminate` or `done`. Carbon syncs the
  category, never a company's own Jira status.
- **Transition** — the only way Jira changes an issue's status. A push picks a
  transition whose target is in the wanted category.
- **Remote link** — the Carbon back-link on an issue.
- **Signing secret** — the "Secret" a Jira admin types on the webhook. It is
  optional and vaulted (`SECRET_KEYS`); an empty field keeps the stored value.
- **Hidden email** — Jira can send an assignee with no `emailAddress` (the user hides it). The inbound sync
  then keeps Carbon's assignee (`packages/ee/src/issue-sync/engine.server.ts`, `JiraUserSchema`).

## Never

- Require a webhook signature. The webhook is made by hand in Jira, so an
  install without a secret must keep syncing; it logs a warning instead.
- Select employees without `user!inner(email)`: without `!inner`, PostgREST
  filters only the embed and returns every employee.
- Search other than through `searchIssues`, which uses `/search/jql`. Jira's
  older search endpoint answers 410.
- Trust a webhook payload's fields. The job reads the issue from Jira.

## How it connects

- **issue sync** — `applyIssue`, `unlinkDeletedIssue` and the push live in the
  engine; see `packages/ee/src/issue-sync/AGENTS.md`.
- **integrations** — `defineIntegration` registers it; it is active only when
  `JIRA_CLIENT_ID` is set.
- **webhook signatures** — `verifyHmacSha256Signature` is shared with Linear
  and Ramp.
- **ERP UI** — `apps/erp/app/components/ActionTasks/Jira/`, shown only when the
  company has Jira installed.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `.ai/specs/2026-10-17-issue-tracker-sync.md`
- Sibling: `packages/ee/src/linear/AGENTS.md`

## Code outside this folder

Nothing loads this guide for these files.

- `packages/jobs/src/inngest/functions/integrations/jira.ts`
- `apps/erp/app/routes/api+/integrations.jira.*.ts`
- `apps/erp/app/components/ActionTasks/Jira/**`
