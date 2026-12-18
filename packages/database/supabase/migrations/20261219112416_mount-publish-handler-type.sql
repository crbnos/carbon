-- Mount push on change: a change to a customer, supplier or part asks for a
-- push of that entity type on its own event-system handler type,
-- MOUNT_PUBLISH. The list below restates the newest CHECK (20261021013100)
-- plus MOUNT_PUBLISH.

ALTER TABLE "eventSystemSubscription"
  DROP CONSTRAINT IF EXISTS "eventSystemSubscription_handlerType_check";

ALTER TABLE "eventSystemSubscription"
  ADD CONSTRAINT "eventSystemSubscription_handlerType_check"
  CHECK ("handlerType" IN (
    'WEBHOOK', 'WORKFLOW', 'SYNC', 'SEARCH', 'AUDIT', 'EMBEDDING', 'ISSUE_SYNC',
    'MOUNT_PUBLISH'
  ));
