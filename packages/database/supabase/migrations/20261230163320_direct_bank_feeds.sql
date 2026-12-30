-- Several bank integrations can coexist. Only accounting and spend are exclusive.
ALTER TABLE "integration" DROP CONSTRAINT IF EXISTS "integration_providerRole_check";
ALTER TABLE "integration" ADD CONSTRAINT "integration_providerRole_check"
  CHECK ("providerRole" IS NULL OR "providerRole" IN ('accounting', 'spend', 'oee', 'banking'));

-- Forked from 20261013030022_oee-provider.sql. Banking also allows multiple providers.
CREATE OR REPLACE FUNCTION public.check_single_active_provider_role()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_conflict TEXT;
BEGIN
  IF NEW."active" IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD."active" IS TRUE THEN
    RETURN NEW;
  END IF;

  SELECT "providerRole" INTO v_role FROM "integration" WHERE id = NEW."id";
  IF v_role IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_role IN ('oee', 'banking') THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      NEW."companyId" || E'\x1f' || 'providerRole' || E'\x1f' || v_role, 0
    )
  );

  SELECT ci."id" INTO v_conflict
  FROM "companyIntegration" ci
  JOIN "integration" i ON i.id = ci."id"
  WHERE ci."companyId" = NEW."companyId"
    AND ci."active" IS TRUE
    AND ci."id" <> NEW."id"
    AND i."providerRole" = v_role
  LIMIT 1;

  IF v_conflict IS NOT NULL THEN
    RAISE EXCEPTION
      'Only one active % integration is allowed per company; % is already active',
      v_role, v_conflict
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

INSERT INTO "integration" ("id", "jsonschema")
VALUES ('plaid', '{"type": "object", "properties": {}}'::json)
ON CONFLICT ("id") DO NOTHING;

UPDATE "integration" SET "providerRole" = 'banking'
  WHERE "id" = 'plaid' AND "providerRole" IS DISTINCT FROM 'banking';

CREATE TABLE IF NOT EXISTS "bankFeedConnection" (
  "id" TEXT NOT NULL DEFAULT id('bfc'),
  "companyId" TEXT NOT NULL REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "integration" TEXT NOT NULL REFERENCES "integration"("id") ON DELETE RESTRICT,
  "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'reconnect', 'disconnected')),
  "secretRef" TEXT,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  PRIMARY KEY ("id", "companyId")
);

ALTER TABLE "bankFeedConnection" ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS "bankFeedConnection_companyId_idx" ON "bankFeedConnection" ("companyId");
CREATE INDEX IF NOT EXISTS "bankFeedConnection_createdBy_idx" ON "bankFeedConnection" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankFeedConnection_updatedBy_idx" ON "bankFeedConnection" ("updatedBy");
CREATE INDEX IF NOT EXISTS "bankFeedConnection_integration_idx" ON "bankFeedConnection" ("integration");

-- Only the server can bind a register. The shared external mapping supplies
-- the opaque account id, but cannot change the identity approved at setup.
CREATE TABLE IF NOT EXISTS "bankFeed" (
  "id" TEXT NOT NULL DEFAULT id('bfd'),
  "companyId" TEXT NOT NULL REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "connectionId" TEXT NOT NULL,
  "accountRefHash" TEXT NOT NULL,
  "bankAccountId" TEXT NOT NULL,
  "startDate" DATE NOT NULL,
  "checkpoint" TEXT,
  "history" TEXT NOT NULL DEFAULT 'waiting' CHECK ("history" IN ('waiting', 'partial', 'ready')),
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "lastSyncedAt" TIMESTAMP WITH TIME ZONE,
  "lastError" TEXT,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  PRIMARY KEY ("id", "companyId"),
  FOREIGN KEY ("connectionId", "companyId") REFERENCES "bankFeedConnection"("id", "companyId") ON DELETE CASCADE,
  FOREIGN KEY ("bankAccountId", "companyId") REFERENCES "bankAccount"("id", "companyId") ON DELETE RESTRICT
);

ALTER TABLE "bankFeed" ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS "bankFeed_companyId_idx" ON "bankFeed" ("companyId");
CREATE INDEX IF NOT EXISTS "bankFeed_createdBy_idx" ON "bankFeed" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankFeed_updatedBy_idx" ON "bankFeed" ("updatedBy");
CREATE INDEX IF NOT EXISTS "bankFeed_connectionId_idx" ON "bankFeed" ("connectionId", "companyId");
CREATE INDEX IF NOT EXISTS "bankFeed_bankAccountId_idx" ON "bankFeed" ("bankAccountId", "companyId");

CREATE UNIQUE INDEX IF NOT EXISTS "bankFeed_active_register"
  ON "bankFeed" ("companyId", "bankAccountId") WHERE "active";
CREATE UNIQUE INDEX IF NOT EXISTS "bankFeed_active_account"
  ON "bankFeed" ("companyId", "connectionId", "accountRefHash") WHERE "active";

CREATE TABLE IF NOT EXISTS "bankFeedReview" (
  "id" TEXT NOT NULL DEFAULT id('bfr'),
  "companyId" TEXT NOT NULL REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "feedId" TEXT NOT NULL,
  "bankStatementLineId" TEXT,
  "externalLineHash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "observed" JSONB,
  "resolvedAt" TIMESTAMP WITH TIME ZONE,
  "resolution" TEXT,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  PRIMARY KEY ("id", "companyId"),
  UNIQUE ("companyId", "feedId", "fingerprint"),
  FOREIGN KEY ("feedId", "companyId") REFERENCES "bankFeed"("id", "companyId") ON DELETE CASCADE,
  FOREIGN KEY ("bankStatementLineId", "companyId") REFERENCES "bankStatementLine"("id", "companyId") ON DELETE SET NULL ("bankStatementLineId")
);

ALTER TABLE "bankFeedReview" ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS "bankFeedReview_companyId_idx" ON "bankFeedReview" ("companyId");
CREATE INDEX IF NOT EXISTS "bankFeedReview_createdBy_idx" ON "bankFeedReview" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankFeedReview_updatedBy_idx" ON "bankFeedReview" ("updatedBy");
CREATE INDEX IF NOT EXISTS "bankFeedReview_feedId_idx" ON "bankFeedReview" ("feedId", "companyId");
CREATE INDEX IF NOT EXISTS "bankFeedReview_bankStatementLineId_idx" ON "bankFeedReview" ("bankStatementLineId", "companyId");

-- A company deletion must clean up its Vault entries as well. Restrict
-- cleanup to the generated name and the original secret id together.
CREATE OR REPLACE FUNCTION public.delete_bank_feed_secret()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."secretRef" IS NOT DISTINCT FROM OLD."secretRef" THEN
    RETURN NEW;
  END IF;
  DELETE FROM vault.secrets
    WHERE name = 'bank-feed:' || OLD."companyId" || ':' || OLD."id"
      AND id::text = OLD."secretRef";
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS "deleteBankFeedSecret" ON "bankFeedConnection";
CREATE TRIGGER "deleteBankFeedSecret"
  AFTER DELETE OR UPDATE OF "secretRef" ON "bankFeedConnection"
  FOR EACH ROW WHEN (OLD."secretRef" IS NOT NULL)
  EXECUTE FUNCTION public.delete_bank_feed_secret();
