# @carbon/notifications

The names a notification is made of (event, topic, destination) and the pure
helpers that map and render them. It does no I/O and sends nothing.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/notifications && pnpm exec vitest list
```

No test in `e2e/database/` covers this package.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Every `NotificationEvent` maps to one `NotificationTopic`. An event with no
  arm in `getNotificationTopic` lands in General.
- The in-app destination is always added and cannot be opted out of. The
  fan-out in `packages/jobs` does this, not this package.
- Browser push follows in-app: every notification pushes, with no switch per
  topic.

## Where to start reading

- Event to topic: `getNotificationTopic`.
- What the settings page lists and offers: `USER_FACING_NOTIFICATION_TOPICS`,
  `getNotificationTopicChannels`, `isNotificationTopicEnabledByDefault`.
- Where a preference row is stored: `getNotificationTopicScope`,
  `notificationPreferenceCompanyId`.
- A message body as links and text: `renderInlineLinks`, `renderSlackMrkdwn`.

## Domain terms

- **Event** — what happened (`NotificationEvent`). Its content is read from its
  source document.
- **Workflow event** — the one event whose text comes in the payload (a title
  and a body). The body is written by a customer, so `renderInlineLinks` is a
  security boundary: only a link to the app's own https origin becomes a link.
- **Topic** — the group a user turns on or off (`NotificationTopic`). Its
  string is stored in the database, so renaming one needs a migration.
- **Destination** — in-app, email or Slack (`NotificationDestination`). Push is
  not one.
- **Channel** — a switch a topic's settings row offers
  (`NotificationPreferenceChannel`).
- **Account topic** — a topic with one setting across all of a user's
  companies. Its preference row has no company. Only the changelog newsletter
  is one; it is also email-only and off until the user opts in.
- **Stored topic** — the column is text. Narrow it with `isNotificationTopic`
  before you pass it to a helper.
- A new topic is also added to `USER_FACING_NOTIFICATION_TOPICS`, or the
  settings page does not show it.
- Making a topic account-level is one arm in `getNotificationTopicScope` and a
  data migration that folds its rows into one per user. Copy
  `packages/database/supabase/migrations/20261019124417_account-notification-preferences.sql`.

## Never

- Put fan-out, a database read or any I/O in this package.
- Send a notification directly. Call `trigger` with `notify`.
- Rename a `NotificationTopic` value, or add a destination, without asking.
- Render a body for a new channel inside the fan-out job. Its rendition goes
  beside the others here.

## How it connects

- **packages/lib** — the typed payload in `packages/lib/src/events.ts` and the
  `trigger` helper in `packages/lib/src/trigger.ts`.
- **packages/jobs** — the fan-out:
  `packages/jobs/src/inngest/functions/notifications/notify.ts`. The workflow
  notify action is `packages/jobs/src/workflows/actions/notify.ts`.
- **packages/documents** — `NotificationEmail.tsx` renders the segments.
- **apps** — the ERP's `users.service.ts` reads and writes preferences with
  `notificationPreferenceCompanyId`.
- It imports no workspace package.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/notifications
```

## Design records

None. See `.claude/rules/event-system.md` for the jobs side.
