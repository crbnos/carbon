-- matchIntercompanyTransactions paired every sale of an amount with every
-- purchase of it, so a sale with no counterpart read as Matched and its anchor
-- was not the other side's. It now pairs them one to one.
CREATE OR REPLACE FUNCTION "matchIntercompanyTransactions" (
  p_company_group_id TEXT
)
RETURNS TABLE (
  "id" TEXT,
  "sourceCompanyId" TEXT,
  "targetCompanyId" TEXT,
  "amount" NUMERIC,
  "status" TEXT,
  "matchedWithId" TEXT
)
LANGUAGE "plpgsql"
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  -- Check that user belongs to at least one company in this group
  IF NOT EXISTS (
    SELECT 1
    FROM "userToCompany" utc
    INNER JOIN "company" c ON c."id" = utc."companyId"
    WHERE utc."userId" = auth.uid()::text
      AND utc."role" = 'employee'
      AND c."companyGroupId" = p_company_group_id
  ) THEN
    RAISE EXCEPTION 'Insufficient permissions to match intercompany transactions';
  END IF;

  -- Match each unmatched transaction to one reciprocal one: the first of an
  -- amount and currency a company has with a partner to the partner's first,
  -- the second to the second. One with no counterpart left stays Unmatched.
  WITH ranked AS (
    SELECT
      t.*,
      ROW_NUMBER() OVER (
        PARTITION BY t."sourceCompanyId", t."targetCompanyId", t."amount", t."currencyCode"
        ORDER BY t."createdAt", t."id"
      ) AS "position"
    FROM "intercompanyTransaction" t
    WHERE t."companyGroupId" = p_company_group_id
      AND t."status" = 'Unmatched'
  ),
  matches AS (
    SELECT
      src."id" AS "sourceId",
      tgt."id" AS "targetId"
    FROM ranked src
    INNER JOIN ranked tgt
      ON src."sourceCompanyId" = tgt."targetCompanyId"
      AND src."targetCompanyId" = tgt."sourceCompanyId"
      AND src."amount" = tgt."amount"
      AND src."currencyCode" = tgt."currencyCode"
      AND src."position" = tgt."position"
    WHERE src."sourceCompanyId" < tgt."sourceCompanyId"
  )
  UPDATE "intercompanyTransaction" ict
  SET
    "status" = 'Matched',
    "targetJournalLineId" = CASE
      WHEN ict."id" = m."sourceId" THEN (SELECT t."sourceJournalLineId" FROM "intercompanyTransaction" t WHERE t."id" = m."targetId")
      ELSE (SELECT t."sourceJournalLineId" FROM "intercompanyTransaction" t WHERE t."id" = m."sourceId")
    END,
    "updatedAt" = NOW()
  FROM matches m
  WHERE ict."id" IN (m."sourceId", m."targetId");

  -- Return current state
  RETURN QUERY
  SELECT
    ict."id",
    ict."sourceCompanyId",
    ict."targetCompanyId",
    ict."amount",
    ict."status",
    ict."targetJournalLineId" AS "matchedWithId"
  FROM "intercompanyTransaction" ict
  WHERE ict."companyGroupId" = p_company_group_id
  ORDER BY ict."createdAt" DESC;
END;
$$;
