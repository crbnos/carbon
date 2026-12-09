# @carbon/notifications

The names a notification is made of (event, topic, destination) and the pure helpers that map and render them. It does no I/O and sends nothing.

## Rules no test proves yet

- Every `NotificationEvent` maps to one `NotificationTopic`. An event with no arm in `getNotificationTopic` lands in General.
- The in-app destination is always added and cannot be opted out of. The fan-out in `packages/jobs` does this, not this package.
- Browser push follows in-app: every notification pushes, with no switch per topic.

## Domain terms

- Workflow event — the one event whose text comes in the payload (a title and a body). The body is written by a customer, so `renderInlineLinks` is a security boundary: only a link to the app's own https origin becomes a link.
- Topic — the group a user turns on or off (`NotificationTopic`). Its string is stored in the database, so renaming one needs a migration.
- A new topic is also added to `USER_FACING_NOTIFICATION_TOPICS`, or the settings page does not show it.
- Making a topic account-level is one arm in `getNotificationTopicScope` and a data migration that folds its rows into one per user. Copy `packages/database/supabase/migrations/20261019124417_account-notification-preferences.sql`.

## Never

- Put fan-out, a database read or any I/O in this package.
- Send a notification directly. Call `trigger` with `notify`.
- Rename a `NotificationTopic` value, or add a destination, without asking.
- Render a body for a new channel inside the fan-out job. Its rendition goes beside the others here.
