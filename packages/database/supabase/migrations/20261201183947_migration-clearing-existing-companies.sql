-- Migration Clearing for the companies that predate it.
--
-- 20261009004448 added accountDefault."migrationClearingAccount" empty and only
-- the seed filled it, so a company older than that cannot set up accounting
-- until someone adds the account by hand. It also got no foreign key, the only
-- default without one: a backup restored into another company kept the source
-- company's account, and deleting the account left the default dangling.
--
-- Only companies with no cutover are filled: the account is used once, by the
-- enable. An account is never chosen by its number, which users edit.

SET lock_timeout = '5s';

-- 1) A default that names no account, or another group's, is empty.
UPDATE "accountDefault" ad
SET "migrationClearingAccount" = NULL, "updatedBy" = 'system'
WHERE ad."migrationClearingAccount" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "account" a
    JOIN "company" c ON c."companyGroupId" = a."companyGroupId"
    WHERE a."id" = ad."migrationClearingAccount" AND c."id" = ad."companyId"
  );

-- 2) One account per company group with a company to fill: the one a company of
-- the group already uses, else an Equity posting account of that name, else a
-- new one.
DO $clearing$
DECLARE
  grp TEXT;
  clearing_id TEXT;
  clearing_name TEXT;
  clearing_number TEXT;
  parent_id TEXT;
BEGIN
  FOR grp IN
    SELECT DISTINCT c."companyGroupId"
    FROM "accountDefault" ad
    JOIN "company" c ON c."id" = ad."companyId"
    JOIN "companySettings" cs ON cs."id" = c."id"
    WHERE ad."migrationClearingAccount" IS NULL
      AND cs."accountingCutoverDate" IS NULL
      AND c."companyGroupId" IS NOT NULL
      AND EXISTS (SELECT 1 FROM "account" a WHERE a."companyGroupId" = c."companyGroupId")
  LOOP
    -- The chart of one group at a time, against a user adding the same number.
    PERFORM 1 FROM "account" a WHERE a."companyGroupId" = grp FOR UPDATE;

    SELECT a."id" INTO clearing_id
    FROM "accountDefault" ad
    JOIN "company" c ON c."id" = ad."companyId"
    JOIN "account" a ON a."id" = ad."migrationClearingAccount"
    WHERE c."companyGroupId" = grp
      AND a."class" = 'Equity' AND a."active" AND NOT a."isGroup"
    ORDER BY ad."companyId"
    LIMIT 1;

    IF clearing_id IS NULL THEN
      SELECT a."id" INTO clearing_id
      FROM "account" a
      WHERE a."companyGroupId" = grp
        AND lower(trim(a."name")) IN ('migration clearing', 'migration clearing (carbon)')
        AND a."class" = 'Equity' AND a."active" AND NOT a."isGroup"
      ORDER BY a."name", a."id"
      LIMIT 1;
    END IF;

    IF clearing_id IS NULL THEN
      -- A leaf's name is unique in its group. A name already taken belongs to
      -- an account that cannot be used (inactive, or not Equity).
      SELECT n.name INTO clearing_name
      FROM (VALUES (1, 'Migration Clearing'), (2, 'Migration Clearing (Carbon)')) AS n(rank, name)
      WHERE NOT EXISTS (
        SELECT 1 FROM "account" a
        WHERE a."companyGroupId" = grp AND NOT a."isGroup" AND a."name" = n.name
      )
      ORDER BY n.rank
      LIMIT 1;

      SELECT n::TEXT INTO clearing_number
      FROM generate_series(3400, 9999) AS n
      WHERE NOT EXISTS (
        SELECT 1 FROM "account" a
        WHERE a."companyGroupId" = grp AND a."number" = n::TEXT
      )
      ORDER BY n
      LIMIT 1;

      IF clearing_name IS NULL OR clearing_number IS NULL THEN
        RAISE NOTICE 'migration-clearing: company group % has no free name or number; its companies are left empty', grp;
        CONTINUE;
      END IF;

      -- The parent: the Equity group by name (a group has no number), else the
      -- group of the Retained Earnings default, else the Balance Sheet root.
      SELECT p.id INTO parent_id
      FROM (
        SELECT 1 AS rank, g."id" AS id
        FROM "account" g
        WHERE g."companyGroupId" = grp AND g."isGroup"
          AND g."class" = 'Equity' AND g."name" = 'Equity'
        UNION ALL
        SELECT 2, g."id"
        FROM "accountDefault" ad
        JOIN "company" c ON c."id" = ad."companyId"
        JOIN "account" re ON re."id" = ad."retainedEarningsAccount"
        JOIN "account" g ON g."id" = re."parentId"
        WHERE c."companyGroupId" = grp AND re."class" = 'Equity'
          AND g."companyGroupId" = grp AND g."isGroup"
        UNION ALL
        SELECT 3, g."id"
        FROM "account" g
        WHERE g."companyGroupId" = grp AND g."isGroup" AND g."isSystem"
          AND g."parentId" IS NULL AND g."incomeBalance" = 'Balance Sheet'
      ) AS p
      ORDER BY p.rank, p.id
      LIMIT 1;

      IF parent_id IS NULL THEN
        RAISE NOTICE 'migration-clearing: company group % has no Equity group; account % is at the chart root',
          grp, clearing_number;
      END IF;

      INSERT INTO "account" (
        "number", "name", "class", "accountType", "incomeBalance", "consolidatedRate",
        "parentId", "isGroup", "active", "isSystem", "companyGroupId", "createdBy"
      )
      VALUES (
        clearing_number, clearing_name, 'Equity', 'Equity - No Close', 'Balance Sheet', 'Historical',
        parent_id, FALSE, TRUE, FALSE, grp, 'system'
      )
      RETURNING "id" INTO clearing_id;
    END IF;

    UPDATE "accountDefault" ad
    SET "migrationClearingAccount" = clearing_id, "updatedBy" = 'system'
    FROM "company" c
    JOIN "companySettings" cs ON cs."id" = c."id"
    WHERE c."id" = ad."companyId"
      AND c."companyGroupId" = grp
      AND cs."accountingCutoverDate" IS NULL
      AND ad."migrationClearingAccount" IS NULL;
  END LOOP;
END $clearing$;

-- 3) The foreign key and its index.
CREATE INDEX IF NOT EXISTS "accountDefault_migrationClearingAccount_idx"
  ON "accountDefault" ("migrationClearingAccount");

ALTER TABLE "accountDefault"
  DROP CONSTRAINT IF EXISTS "accountDefault_migrationClearingAccount_fkey";
ALTER TABLE "accountDefault"
  ADD CONSTRAINT "accountDefault_migrationClearingAccount_fkey"
    FOREIGN KEY ("migrationClearingAccount") REFERENCES "account"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

RESET lock_timeout;
