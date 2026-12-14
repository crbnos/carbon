-- SPDX-License-Identifier: AGPL-3.0-only
-- Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
-- including ports, remain AGPLv3; serving them over a network requires releasing their source.

-- Regression tests for accounting.customerCredit RBAC enforcement on customer credit-hold statuses.
-- All fixtures and role changes are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION pg_temp.act_as(user_id text) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.path', '/test', true);
END;
$fn$;

DO $proof$
DECLARE
  v_group text;
  v_company text;
  v_sales_rep text := gen_random_uuid()::text;
  v_credit_mgr text := gen_random_uuid()::text;
  v_status_lead text;
  v_status_active text;
  v_status_hold text;
  v_status_delinquent text;
  v_customer text;
  v_blocked boolean;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy")
    VALUES ('CreditHold ' || id(), 'system') RETURNING id INTO v_group;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('CreditHold Co', v_group, 'USD', 'America/New_York') RETURNING id INTO v_company;

  INSERT INTO "user" (id, email) VALUES
    (v_sales_rep, v_sales_rep || '@test.invalid'),
    (v_credit_mgr, v_credit_mgr || '@test.invalid');

  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES
    (v_sales_rep, v_company, 'employee'),
    (v_credit_mgr, v_company, 'employee');

  -- Sales rep has Sales (customers + statuses) at Edit, but NO accounting.customerCredit.
  INSERT INTO permission ("companyId", "userId", module, page, level, "createdBy") VALUES
    (v_company, v_sales_rep, 'Sales', 'sales.customers', 'Edit', 'system'),
    (v_company, v_sales_rep, 'Sales', 'sales.statuses', 'Edit', 'system'),
    (v_company, v_credit_mgr, 'Sales', 'sales.customers', 'Edit', 'system'),
    (v_company, v_credit_mgr, 'Sales', 'sales.statuses', 'Edit', 'system'),
    (v_company, v_credit_mgr, 'Accounting', 'accounting.customerCredit', 'Edit', 'system');

  INSERT INTO "customerStatus" (name, "creditHold", "companyId", "createdBy")
    VALUES ('Lead', FALSE, v_company, 'system') RETURNING id INTO v_status_lead;
  INSERT INTO "customerStatus" (name, "creditHold", "companyId", "createdBy")
    VALUES ('Active', FALSE, v_company, 'system') RETURNING id INTO v_status_active;
  INSERT INTO "customerStatus" (name, "creditHold", "companyId", "createdBy")
    VALUES ('On Hold', TRUE, v_company, 'system') RETURNING id INTO v_status_hold;

  INSERT INTO customer (name, "customerStatusId", "companyId", "createdBy")
    VALUES ('Acme Orbital', v_status_lead, v_company, 'system') RETURNING id INTO v_customer;

  SET LOCAL ROLE authenticated;

  -- 1. Sales rep CAN change between non-hold statuses (Lead -> Active).
  PERFORM pg_temp.act_as(v_sales_rep);
  UPDATE customer SET "customerStatusId" = v_status_active WHERE id = v_customer;

  -- 2. Sales rep is BLOCKED from putting a customer On Hold.
  v_blocked := false;
  BEGIN
    UPDATE customer SET "customerStatusId" = v_status_hold WHERE id = v_customer;
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Expected sales rep without accounting.customerCredit to be blocked from placing customer On Hold';
  END IF;

  -- 3. Sales rep is BLOCKED from toggling creditHold on customerStatus.
  v_blocked := false;
  BEGIN
    UPDATE "customerStatus" SET "creditHold" = FALSE WHERE id = v_status_hold;
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Expected sales rep without accounting.customerCredit to be blocked from clearing creditHold flag';
  END IF;

  -- 4. Credit manager CAN place customer On Hold and create a Delinquent hold status.
  PERFORM pg_temp.act_as(v_credit_mgr);
  UPDATE customer SET "customerStatusId" = v_status_hold WHERE id = v_customer;

  INSERT INTO "customerStatus" (name, "creditHold", "companyId", "createdBy")
    VALUES ('Delinquent', TRUE, v_company, v_credit_mgr) RETURNING id INTO v_status_delinquent;
  UPDATE customer SET "customerStatusId" = v_status_delinquent WHERE id = v_customer;

  -- 5. Sales rep is BLOCKED from lifting credit hold (Delinquent -> Active).
  PERFORM pg_temp.act_as(v_sales_rep);
  v_blocked := false;
  BEGIN
    UPDATE customer SET "customerStatusId" = v_status_active WHERE id = v_customer;
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Expected sales rep without accounting.customerCredit to be blocked from lifting credit hold';
  END IF;

  -- 6. Credit manager CAN lift credit hold (Delinquent -> Active).
  PERFORM pg_temp.act_as(v_credit_mgr);
  UPDATE customer SET "customerStatusId" = v_status_active WHERE id = v_customer;

  RESET ROLE;
END;
$proof$;

ROLLBACK;
