-- Mount push on change: a change to a customer, supplier or part asks for a
-- push of that entity type on its own event-system handler type,
-- MOUNT_PUBLISH. The list below restates the newest CHECK (20261021013100)
-- plus MOUNT_PUBLISH. Every write on an evented table reads this table, so
-- the swap gives up rather than queue those writes behind a long wait.

SET lock_timeout = '5s';

ALTER TABLE "eventSystemSubscription"
  DROP CONSTRAINT IF EXISTS "eventSystemSubscription_handlerType_check";

ALTER TABLE "eventSystemSubscription"
  ADD CONSTRAINT "eventSystemSubscription_handlerType_check"
  CHECK ("handlerType" IN (
    'WEBHOOK', 'WORKFLOW', 'SYNC', 'SEARCH', 'AUDIT', 'EMBEDDING', 'ISSUE_SYNC',
    'MOUNT_PUBLISH'
  ));

RESET lock_timeout;
