-- SPDX-License-Identifier: AGPL-3.0-only
-- Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
-- including ports, remain AGPLv3; serving them over a network requires releasing their source.

ALTER TABLE "customerStatus"
  ADD COLUMN IF NOT EXISTS "creditHold" BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE "customerStatus"
SET "creditHold" = TRUE
WHERE "name" = 'On Hold'
  AND "creditHold" = FALSE;
