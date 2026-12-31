-- RLS rules of the permission foundations: journal writes, supplier and customer pages, invoice
-- viewers' contacts, party contacts and addresses, employee roles, the Admin role, and `privateReads` pages.
-- Run from the repository root against an existing local database:
-- pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f tests/integration/sql/permission-foundations.test.sql
-- All fixtures and role changes are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '120s';

CREATE FUNCTION pg_temp.act_as(user_id text) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.path', '/test', true);
END;
$fn$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated;

DO $proof$
DECLARE
  grp text; company_a text; company_b text;
  role_a text; role_b text;
  intercompany text := gen_random_uuid()::text;  -- Intercompany at Create only
  suppliers text := gen_random_uuid()::text;     -- Suppliers at Edit only
  customers text := gen_random_uuid()::text;     -- Customers at Edit only
  newcomer text := gen_random_uuid()::text;      -- a user with no employee row yet
  sales_invoices text := gen_random_uuid()::text;    -- Sales Invoices at View only
  purchase_invoices text := gen_random_uuid()::text; -- Purchase Invoices at View only
  both_invoices text := gen_random_uuid()::text;     -- Sales Invoices at View in A and B
  holidays text := gen_random_uuid()::text;      -- People › Holidays at View only
  employees text := gen_random_uuid()::text;     -- People › Employees at View only
  timecards text := gen_random_uuid()::text;     -- People › Timecards at View only
  payroll text := gen_random_uuid()::text;       -- People › Payroll Totals at View only
  payment_terms text := gen_random_uuid()::text; -- Accounting › Payment Terms at View only
  bank_accounts text := gen_random_uuid()::text; -- Accounting › Bank Accounts at View only
  analyst text := gen_random_uuid()::text;
  analyst_role text;
  cash_account text; register_a text; register_b text; statement_a text;
  worker text := gen_random_uuid()::text;        -- no grant: owns a time card
  admin text := gen_random_uuid()::text;         -- on company A's Admin role
  admin_role text;
  time_card text; payroll_total text; supplier_bank text; customer_bank text;
  foreign_address text;
  customer_contact text; supplier_contact text;
  customer_link_a text; supplier_link_a text; customer_link_b text; supplier_link_b text;
  customer_b text; supplier_b text; contact_b text;
  customer_address text; supplier_address text;
  supplier_a text; process_a text; supplier_process text;
  customer_a text; part text; customer_part text;
  n int;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Permission foundations ' || id(), 'system') RETURNING id INTO grp;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Permission foundations A', grp, 'USD', 'America/New_York') RETURNING id INTO company_a;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Permission foundations B', grp, 'USD', 'America/New_York') RETURNING id INTO company_b;
  -- Each company's all-employees group, which the employeeType interceptor joins.
  INSERT INTO "group" (id, name, "companyId")
  SELECT '00000000-0000-' || substring(c, 1, 4) || '-' || substring(c, 5, 4) || '-' || substring(c, 9, 12),
         'Permission foundations employees', c
  FROM unnest(ARRAY[company_a, company_b]) AS c
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Role A', company_a) RETURNING id INTO role_a;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Role B', company_b) RETURNING id INTO role_b;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Financial analyst', company_a) RETURNING id INTO analyst_role;
  INSERT INTO "user" (id, email) VALUES
    (intercompany, intercompany || '@authz.invalid'),
    (suppliers, suppliers || '@authz.invalid'),
    (customers, customers || '@authz.invalid'),
    (newcomer, newcomer || '@authz.invalid'),
    (sales_invoices, sales_invoices || '@authz.invalid'),
    (purchase_invoices, purchase_invoices || '@authz.invalid'),
    (both_invoices, both_invoices || '@authz.invalid'),
    (holidays, holidays || '@authz.invalid'),
    (employees, employees || '@authz.invalid'),
    (timecards, timecards || '@authz.invalid'),
    (payroll, payroll || '@authz.invalid'),
    (payment_terms, payment_terms || '@authz.invalid'),
    (bank_accounts, bank_accounts || '@authz.invalid'),
    (analyst, analyst || '@authz.invalid'),
    (worker, worker || '@authz.invalid'),
    (admin, admin || '@authz.invalid');
  INSERT INTO employee (id, "companyId", "employeeTypeId", active) VALUES
    (intercompany, company_a, role_a, true),
    (suppliers, company_a, role_a, true),
    (customers, company_a, role_a, true),
    (sales_invoices, company_a, role_a, true),
    (purchase_invoices, company_a, role_a, true),
    (both_invoices, company_a, role_a, true),
    (both_invoices, company_b, role_b, true),
    (holidays, company_a, role_a, true),
    (employees, company_a, role_a, true),
    (timecards, company_a, role_a, true),
    (payroll, company_a, role_a, true),
    (payment_terms, company_a, role_a, true),
    (bank_accounts, company_a, role_a, true),
    (analyst, company_a, analyst_role, true),
    (worker, company_a, role_a, true);
  INSERT INTO "employeeType" (name, "companyId", "systemType", protected)
    VALUES ('Admin', company_a, 'Admin', true) RETURNING id INTO admin_role;
  INSERT INTO employee (id, "companyId", "employeeTypeId", active) VALUES (admin, company_a, admin_role, true);
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES
    (intercompany, company_a, 'employee'),
    (suppliers, company_a, 'employee'),
    (customers, company_a, 'employee'),
    (sales_invoices, company_a, 'employee'),
    (purchase_invoices, company_a, 'employee'),
    (both_invoices, company_a, 'employee'),
    (both_invoices, company_b, 'employee'),
    (holidays, company_a, 'employee'),
    (employees, company_a, 'employee'),
    (timecards, company_a, 'employee'),
    (payroll, company_a, 'employee'),
    (payment_terms, company_a, 'employee'),
    (bank_accounts, company_a, 'employee'),
    (analyst, company_a, 'employee'),
    (worker, company_a, 'employee'),
    (admin, company_a, 'employee');
  INSERT INTO permission ("companyId", "userId", module, page, level, "createdBy") VALUES
    (company_a, intercompany, 'Accounting', 'accounting.intercompany', 'Create', 'system'),
    (company_a, suppliers, 'Purchasing', 'purchasing.suppliers', 'Edit', 'system'),
    (company_a, customers, 'Sales', 'sales.customers', 'Edit', 'system'),
    (company_a, sales_invoices, 'Invoicing', 'invoicing.salesInvoices', 'View', 'system'),
    (company_a, purchase_invoices, 'Invoicing', 'invoicing.purchaseInvoices', 'View', 'system'),
    (company_a, both_invoices, 'Invoicing', 'invoicing.salesInvoices', 'View', 'system'),
    (company_b, both_invoices, 'Invoicing', 'invoicing.salesInvoices', 'View', 'system'),
    (company_a, holidays, 'People', 'people.holidays', 'View', 'system'),
    (company_a, employees, 'People', 'people.employees', 'View', 'system'),
    (company_a, timecards, 'People', 'people.timecards', 'View', 'system'),
    (company_a, payroll, 'People', 'people.payrollTotals', 'View', 'system'),
    (company_a, payment_terms, 'Accounting', 'accounting.paymentTerms', 'View', 'system'),
    (company_a, bank_accounts, 'Accounting', 'accounting.bankAccounts', 'View', 'system');
  INSERT INTO permission ("companyId", "employeeTypeId", module, page, level, "createdBy") VALUES
    (company_a, analyst_role, 'Accounting', 'accounting.companyBankAccounts', 'View', 'system'),
    (company_a, analyst_role, 'Accounting', 'accounting.bankReconciliation', 'View', 'system');

  -- The two registers point to the same group chart. A grant follows the company.
  INSERT INTO account (name, class, "accountType", "incomeBalance", "isGroup", "companyGroupId", "createdBy")
    VALUES ('Cash', 'Asset', 'Bank', 'Balance Sheet', false, grp, 'system') RETURNING id INTO cash_account;
  INSERT INTO "bankAccount" (name, "glAccountId", "currencyCode", "companyId", "createdBy")
    VALUES ('Checking', cash_account, 'USD', company_a, 'system') RETURNING id INTO register_a;
  INSERT INTO "bankAccount" (name, "glAccountId", "currencyCode", "companyId", "createdBy")
    VALUES ('Checking', cash_account, 'USD', company_b, 'system') RETURNING id INTO register_b;
  INSERT INTO "bankStatement" ("bankAccountId", "companyId", "startDate", "endDate", "createdBy")
    VALUES (register_a, company_a, '2026-09-01', '2026-09-30', 'system') RETURNING id INTO statement_a;

  INSERT INTO supplier ("readableId", name, "companyId", "createdBy")
    VALUES ('PF-SUP', 'Permission foundations supplier', company_a, 'system') RETURNING id INTO supplier_a;
  INSERT INTO process (name, "defaultStandardFactor", "companyId", "createdBy")
    VALUES ('Permission foundations process', 'Hours/Piece', company_a, 'system') RETURNING id INTO process_a;
  INSERT INTO "supplierProcess" ("supplierId", "processId", "companyId", "createdBy")
    VALUES (supplier_a, process_a, company_a, 'system') RETURNING id INTO supplier_process;
  INSERT INTO customer ("readableId", name, "companyId", "createdBy")
    VALUES ('PF-CUS', 'Permission foundations customer', company_a, 'system') RETURNING id INTO customer_a;
  INSERT INTO item ("readableId", name, type, "itemTrackingType", "companyId", "createdBy")
    VALUES ('PF-PART', 'Permission foundations part', 'Part', 'Inventory', company_a, 'system') RETURNING id INTO part;
  INSERT INTO "customerPartToItem" ("customerId", "customerPartId", "itemId", "companyId")
    VALUES (customer_a, 'PF-CP-1', part, company_a) RETURNING id INTO customer_part;

  -- One contact and one location address on each side.
  INSERT INTO contact ("firstName", "lastName", email, "isCustomer", "companyId")
    VALUES ('Cus', 'Contact', 'cus@authz.invalid', true, company_a) RETURNING id INTO customer_contact;
  INSERT INTO contact ("firstName", "lastName", email, "isCustomer", "companyId")
    VALUES ('Sup', 'Contact', 'sup@authz.invalid', false, company_a) RETURNING id INTO supplier_contact;
  INSERT INTO address ("addressLine1", city, "companyId") VALUES ('1 Customer St', 'Austin', company_a) RETURNING id INTO customer_address;
  INSERT INTO address ("addressLine1", city, "companyId") VALUES ('1 Supplier St', 'Austin', company_a) RETURNING id INTO supplier_address;
  INSERT INTO "customerLocation" (name, "customerId", "addressId", "companyId")
    VALUES ('Customer site', customer_a, customer_address, company_a);
  INSERT INTO "supplierLocation" (name, "supplierId", "addressId", "companyId")
    VALUES ('Supplier site', supplier_a, supplier_address, company_a);
  -- A location of company A naming company B's address, which no B location names.
  INSERT INTO address ("addressLine1", city, "companyId") VALUES ('1 Foreign St', 'Austin', company_b) RETURNING id INTO foreign_address;
  INSERT INTO "customerLocation" (name, "customerId", "addressId", "companyId")
    VALUES ('Foreign site', customer_a, foreign_address, company_a);

  -- Each contact linked to its party in A, and a customer and supplier contact in B.
  INSERT INTO "customerContact" ("customerId", "contactId", "companyId")
    VALUES (customer_a, customer_contact, company_a) RETURNING id INTO customer_link_a;
  INSERT INTO "supplierContact" ("supplierId", "contactId", "companyId")
    VALUES (supplier_a, supplier_contact, company_a) RETURNING id INTO supplier_link_a;
  INSERT INTO customer ("readableId", name, "companyId", "createdBy")
    VALUES ('PF-CUS-B', 'Permission foundations customer B', company_b, 'system') RETURNING id INTO customer_b;
  INSERT INTO supplier ("readableId", name, "companyId", "createdBy")
    VALUES ('PF-SUP-B', 'Permission foundations supplier B', company_b, 'system') RETURNING id INTO supplier_b;
  INSERT INTO contact ("firstName", "lastName", email, "isCustomer", "companyId")
    VALUES ('B', 'Contact', 'b@authz.invalid', true, company_b) RETURNING id INTO contact_b;
  INSERT INTO "customerContact" ("customerId", "contactId", "companyId")
    VALUES (customer_b, contact_b, company_b) RETURNING id INTO customer_link_b;
  INSERT INTO "supplierContact" ("supplierId", "contactId", "companyId")
    VALUES (supplier_b, contact_b, company_b) RETURNING id INTO supplier_link_b;

  INSERT INTO "timeCardEntry" ("employeeId", "companyId", "createdBy")
    VALUES (worker, company_a, worker) RETURNING id INTO time_card;
  INSERT INTO "payrollPeriodTotal" ("companyId", "employeeId", "periodStart", "periodEnd", "grossWages", "hoursPaid", "importedBy")
    VALUES (company_a, worker, '2026-01-01', '2026-01-15', 1000, 80, 'system') RETURNING id INTO payroll_total;
  INSERT INTO "supplierBankAccount" ("companyId", "supplierId", name, "createdBy")
    VALUES (company_a, supplier_a, 'PF supplier bank', 'system') RETURNING id INTO supplier_bank;
  INSERT INTO "customerBankAccount" ("companyId", "customerId", name, "createdBy")
    VALUES (company_a, customer_a, 'PF customer bank', 'system') RETURNING id INTO customer_bank;

  EXECUTE 'SET LOCAL ROLE authenticated';

  -- Another page of the module reads no time card; Timecards does; a person reads their own.
  PERFORM pg_temp.act_as(holidays);
  SELECT count(*) INTO n FROM "timeCardEntry" WHERE id = time_card;
  IF n <> 0 THEN RAISE EXCEPTION 'Holidays: View must not read another person''s time card'; END IF;
  PERFORM pg_temp.act_as(employees);
  SELECT count(*) INTO n FROM "timeCardEntry" WHERE id = time_card;
  IF n <> 0 THEN RAISE EXCEPTION 'Employees: View must not read another person''s time card'; END IF;
  PERFORM pg_temp.act_as(timecards);
  SELECT count(*) INTO n FROM "timeCardEntry" WHERE id = time_card;
  IF n <> 1 THEN RAISE EXCEPTION 'Timecards: View must read a time card, read %', n; END IF;
  PERFORM pg_temp.act_as(worker);
  SELECT count(*) INTO n FROM "timeCardEntry" WHERE id = time_card;
  IF n <> 1 THEN RAISE EXCEPTION 'a person must read their own time card, read %', n; END IF;

  -- Payroll totals: Payroll Totals only.
  PERFORM pg_temp.act_as(holidays);
  SELECT count(*) INTO n FROM "payrollPeriodTotal" WHERE id = payroll_total;
  IF n <> 0 THEN RAISE EXCEPTION 'Holidays: View must not read a payroll total'; END IF;
  PERFORM pg_temp.act_as(payroll);
  SELECT count(*) INTO n FROM "payrollPeriodTotal" WHERE id = payroll_total;
  IF n <> 1 THEN RAISE EXCEPTION 'Payroll Totals: View must read a payroll total, read %', n; END IF;

  -- Bank accounts: Bank Accounts only.
  PERFORM pg_temp.act_as(payment_terms);
  SELECT count(*) INTO n FROM "supplierBankAccount" WHERE id = supplier_bank;
  IF n <> 0 THEN RAISE EXCEPTION 'Payment Terms: View must not read a supplier bank account'; END IF;
  SELECT count(*) INTO n FROM "customerBankAccount" WHERE id = customer_bank;
  IF n <> 0 THEN RAISE EXCEPTION 'Payment Terms: View must not read a customer bank account'; END IF;
  PERFORM pg_temp.act_as(bank_accounts);
  SELECT count(*) INTO n FROM "supplierBankAccount" WHERE id = supplier_bank;
  IF n <> 1 THEN RAISE EXCEPTION 'Bank Accounts: View must read a supplier bank account, read %', n; END IF;
  SELECT count(*) INTO n FROM "customerBankAccount" WHERE id = customer_bank;
  IF n <> 1 THEN RAISE EXCEPTION 'Bank Accounts: View must read a customer bank account, read %', n; END IF;

  IF EXISTS (SELECT FROM "bankAccount" WHERE id = register_a)
    OR EXISTS (SELECT FROM "bankStatement" WHERE id = statement_a)
  THEN RAISE EXCEPTION 'Counterparty bank details must not grant access to company banking'; END IF;
  PERFORM pg_temp.act_as(analyst);
  IF NOT EXISTS (SELECT FROM "bankAccount" WHERE id = register_a)
    OR NOT EXISTS (SELECT FROM "bankStatement" WHERE id = statement_a)
    OR EXISTS (SELECT FROM "bankAccount" WHERE id = register_b)
    OR EXISTS (SELECT FROM "customerBankAccount" WHERE id = customer_bank)
  THEN RAISE EXCEPTION 'The analyst should see only company A banking'; END IF;
  PERFORM pg_temp.act_as(admin);
  IF NOT EXISTS (SELECT FROM "bankStatement" WHERE id = statement_a)
  THEN RAISE EXCEPTION 'Company Admin should see bank statements'; END IF;
  UPDATE "bankAccount" SET active = false WHERE id = register_a;
  IF FOUND THEN RAISE EXCEPTION 'Even Admin must use the service to update bank accounts'; END IF;

  -- An invoice viewer reads its own side's contacts and addresses, never the other side's.
  PERFORM pg_temp.act_as(sales_invoices);
  SELECT count(*) INTO n FROM contact WHERE id = customer_contact;
  IF n <> 1 THEN RAISE EXCEPTION 'Sales Invoices: View must read a customer contact, read %', n; END IF;
  SELECT count(*) INTO n FROM contact WHERE id = supplier_contact;
  IF n <> 0 THEN RAISE EXCEPTION 'Sales Invoices: View must not read a supplier contact'; END IF;
  SELECT count(*) INTO n FROM address WHERE id = customer_address;
  IF n <> 1 THEN RAISE EXCEPTION 'Sales Invoices: View must read a customer address, read %', n; END IF;
  SELECT count(*) INTO n FROM address WHERE id = supplier_address;
  IF n <> 0 THEN RAISE EXCEPTION 'Sales Invoices: View must not read a supplier address'; END IF;

  PERFORM pg_temp.act_as(purchase_invoices);
  SELECT count(*) INTO n FROM contact WHERE id = supplier_contact;
  IF n <> 1 THEN RAISE EXCEPTION 'Purchase Invoices: View must read a supplier contact, read %', n; END IF;
  SELECT count(*) INTO n FROM contact WHERE id = customer_contact;
  IF n <> 0 THEN RAISE EXCEPTION 'Purchase Invoices: View must not read a customer contact'; END IF;
  SELECT count(*) INTO n FROM address WHERE id = supplier_address;
  IF n <> 1 THEN RAISE EXCEPTION 'Purchase Invoices: View must read a supplier address, read %', n; END IF;
  SELECT count(*) INTO n FROM address WHERE id = customer_address;
  IF n <> 0 THEN RAISE EXCEPTION 'Purchase Invoices: View must not read a customer address'; END IF;

  -- A party's contacts: its own side's invoice viewer reads them in its company only.
  PERFORM pg_temp.act_as(sales_invoices);
  SELECT count(*) INTO n FROM "customerContact" WHERE id = customer_link_a;
  IF n <> 1 THEN RAISE EXCEPTION 'Sales Invoices: View must read a customer''s contact, read %', n; END IF;
  SELECT count(*) INTO n FROM "customerContact" WHERE id = customer_link_b;
  IF n <> 0 THEN RAISE EXCEPTION 'Sales Invoices: View in A must not read company B''s customer contact'; END IF;
  SELECT count(*) INTO n FROM "supplierContact" WHERE id = supplier_link_a;
  IF n <> 0 THEN RAISE EXCEPTION 'Sales Invoices: View must not read a supplier''s contact'; END IF;

  PERFORM pg_temp.act_as(purchase_invoices);
  SELECT count(*) INTO n FROM "supplierContact" WHERE id = supplier_link_a;
  IF n <> 1 THEN RAISE EXCEPTION 'Purchase Invoices: View must read a supplier''s contact, read %', n; END IF;
  SELECT count(*) INTO n FROM "supplierContact" WHERE id = supplier_link_b;
  IF n <> 0 THEN RAISE EXCEPTION 'Purchase Invoices: View in A must not read company B''s supplier contact'; END IF;
  SELECT count(*) INTO n FROM "customerContact" WHERE id = customer_link_a;
  IF n <> 0 THEN RAISE EXCEPTION 'Purchase Invoices: View must not read a customer''s contact'; END IF;

  PERFORM pg_temp.act_as(both_invoices);
  SELECT count(*) INTO n FROM "customerContact" WHERE id IN (customer_link_a, customer_link_b);
  IF n <> 2 THEN RAISE EXCEPTION 'Sales Invoices: View in A and B must read both companies'' customer contacts, read %', n; END IF;

  -- A location grants only an address of its own company, even to a viewer in both.
  PERFORM pg_temp.act_as(both_invoices);
  SELECT count(*) INTO n FROM address WHERE id = customer_address;
  IF n <> 1 THEN RAISE EXCEPTION 'Sales Invoices: View in A and B must read A''s customer address, read %', n; END IF;
  SELECT count(*) INTO n FROM address WHERE id = foreign_address;
  IF n <> 0 THEN RAISE EXCEPTION 'a location of company A must not grant company B''s address'; END IF;

  -- Intercompany Create does not reach the journal table; the server function writes it as the system.
  PERFORM pg_temp.act_as(intercompany);
  BEGIN
    INSERT INTO journal ("journalEntryId", "companyId", status, "createdBy")
      VALUES ('PF-JE-1', company_a, 'Draft', intercompany);
    RAISE EXCEPTION 'Intercompany Create must not insert a journal through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Suppliers: Edit updates a supplier's process.
  PERFORM pg_temp.act_as(suppliers);
  UPDATE "supplierProcess" SET "leadTime" = 5 WHERE id = supplier_process;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'Suppliers: Edit must update a supplier process, updated %', n; END IF;

  -- Customers: Edit reads a customer part number.
  PERFORM pg_temp.act_as(customers);
  SELECT count(*) INTO n FROM "customerPartToItem" WHERE id = customer_part;
  IF n <> 1 THEN RAISE EXCEPTION 'Customers: Edit must read a customer part number, read %', n; END IF;

  -- A role is renamed by the server only (updateEmployeeType), even by an Admin: the
  -- API roles hold no UPDATE on employeeType.name.
  PERFORM pg_temp.act_as(admin);
  BEGIN
    UPDATE "employeeType" SET name = 'Role A renamed' WHERE id = role_a;
    RAISE EXCEPTION 'the API must not rename a role';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE "employeeType" SET name = 'Owners' WHERE id = admin_role;
    RAISE EXCEPTION 'the API must not rename the Admin role';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  EXECUTE 'RESET ROLE';

  -- An employee's role must belong to the employee's company, on insert and on update.
  BEGIN
    INSERT INTO employee (id, "companyId", "employeeTypeId", active)
      VALUES (newcomer, company_a, role_b, true);
    RAISE EXCEPTION 'an employee must not get another company''s role on insert';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE employee SET "employeeTypeId" = role_b WHERE id = intercompany AND "companyId" = company_a;
    RAISE EXCEPTION 'an employee must not get another company''s role on update';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  -- One key links the tables, under the name the app before this change embeds
  -- (employeeType!employee_employeeTypeId_fkey), so neither app version's embed fails.
  SELECT count(*) INTO n FROM pg_constraint
  WHERE conrelid = '"employee"'::regclass
    AND confrelid = '"employeeType"'::regclass
    AND contype = 'f';
  IF n <> 1 THEN RAISE EXCEPTION 'employee must have one key to employeeType, has %', n; END IF;
  PERFORM 1 FROM pg_constraint
  WHERE conrelid = '"employee"'::regclass
    AND conname = 'employee_employeeTypeId_fkey'
    AND cardinality(conkey) = 2;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the composite key must keep the name employee_employeeTypeId_fkey';
  END IF;
END
$proof$;

ROLLBACK;
