-- A sandbox company delivers mail only to its employees and its allowlist
-- (`filterOutbound`, packages/jobs/src/email/outbound.ts). Both columns live on
-- "company" because a backup never exports, wipes or loads that row: a restore
-- into a sandbox cannot clear the flag or the allowlist.
ALTER TABLE "company"
  ADD COLUMN IF NOT EXISTS "isSandbox" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "sandboxRecipients" TEXT[] NOT NULL DEFAULT '{}';

-- Only Carbon staff set or clear the flag, through the server
-- (`updateCompanySandbox`). RLS limits rows, not columns, and the company UPDATE
-- policy lets an admin write any column. Modelled on
-- guard_company_settings_console_enabled: it reads the request role, so the
-- refusal also holds inside a SECURITY DEFINER function a PostgREST request
-- reaches. The allowlist stays writable by admins under the UPDATE policy.
CREATE OR REPLACE FUNCTION public.guard_company_sandbox_flag()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW."isSandbox" IS DISTINCT FROM OLD."isSandbox"
    AND current_setting('role', true) IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Only Carbon staff can change whether a company is a sandbox'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "guard_company_sandbox_flag" ON "public"."company";
CREATE TRIGGER "guard_company_sandbox_flag"
BEFORE UPDATE ON "public"."company"
FOR EACH ROW
EXECUTE FUNCTION public.guard_company_sandbox_flag();
