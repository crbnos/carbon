-- util.send_inngest_event can write its event to an outbox instead of calling
-- pg_net, one step towards running on Postgres without Supabase's extensions.
--
-- The insert and its NOTIFY are part of the caller's transaction, so an event is
-- sent only if the caller commits, as with pg_net. A relay in the ERP process
-- (LISTEN event_outbox) sends it to Inngest within a second; an Inngest cron
-- drains the same table every minute where no relay runs. See
-- packages/jobs/src/event-outbox.ts.
--
-- util."eventTransport" chooses the path. It stays 'pg_net' until a relay is
-- deployed, because migrations deploy before the services do:
--   UPDATE util."eventTransport" SET transport = 'outbox';

CREATE TABLE IF NOT EXISTS util."eventTransport" (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  transport TEXT NOT NULL DEFAULT 'pg_net' CHECK (transport IN ('pg_net', 'outbox'))
);
INSERT INTO util."eventTransport" DEFAULT VALUES ON CONFLICT DO NOTHING;

-- A queue: every row is deleted once sent, so vacuum often. A row that fails
-- MAX_ATTEMPTS sends stays, dead-lettered, until it is reported and its
-- retention runs out.
CREATE TABLE IF NOT EXISTS util."eventOutbox" (
  -- Sent as the Inngest event id: Inngest drops a second event with the same
  -- id for 24 hours, so sending a row twice (a relay that sent and then died
  -- before deleting it) delivers it once.
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  data JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  -- When a relay may claim it: now, or later while claimed or backing off.
  "availableAt" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  attempts INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  -- Set when the relay gives up: no relay claims it again.
  "failedAt" TIMESTAMPTZ,
  -- Set once a dead-lettered row has been reported, so it is reported once.
  "alertedAt" TIMESTAMPTZ
) WITH (autovacuum_vacuum_scale_factor = 0.01, autovacuum_vacuum_threshold = 100);

-- The claim's: rows still being sent.
CREATE INDEX IF NOT EXISTS "eventOutbox_availableAt_idx" ON util."eventOutbox" ("availableAt")
  WHERE "failedAt" IS NULL;
-- The report's and the prune's: dead-lettered rows only.
CREATE INDEX IF NOT EXISTS "eventOutbox_failedAt_idx" ON util."eventOutbox" ("failedAt")
  WHERE "failedAt" IS NOT NULL;

-- The relay connects as the application's role; the API roles get nothing.
REVOKE ALL ON util."eventOutbox", util."eventTransport" FROM PUBLIC;
GRANT SELECT, UPDATE, DELETE ON util."eventOutbox" TO postgres;
GRANT SELECT ON util."eventTransport" TO postgres;

-- The pg_net path is unchanged from 20261003120557.
CREATE OR REPLACE FUNCTION util.send_inngest_event(p_name TEXT, p_data JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  event_url TEXT;
BEGIN
  IF (SELECT transport FROM util."eventTransport") = 'outbox' THEN
    INSERT INTO util."eventOutbox" (name, data) VALUES (p_name, COALESCE(p_data, '{}'::jsonb));
    -- Postgres sends one notification per channel and payload per transaction.
    PERFORM pg_notify('event_outbox', '');
    RETURN;
  END IF;

  SELECT decrypted_secret INTO event_url
  FROM vault.decrypted_secrets
  WHERE name = 'inngest_event_url';
  IF event_url IS NULL THEN
    RAISE LOG 'send_inngest_event(%) skipped: Vault secret inngest_event_url is not set', p_name;
    RETURN;
  END IF;
  PERFORM net.http_post(
    event_url,
    jsonb_build_object('name', p_name, 'data', COALESCE(p_data, '{}'::jsonb)),
    '{}'::jsonb,
    jsonb_build_object('Content-Type', 'application/json')
  );
EXCEPTION WHEN OTHERS THEN
  RAISE LOG 'send_inngest_event(%) failed: % %', p_name, SQLERRM, SQLSTATE;
END;
$$;
