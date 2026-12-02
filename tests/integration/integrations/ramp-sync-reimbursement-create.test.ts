// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Importing a Ramp reimbursement: it is created once, as a Draft, and never
// written again.

import {
  createRampReimbursement,
  RAMP_REIMBURSEMENT_ENTITY_TYPE,
  type RampReimbursementDraft
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-reimbursement";
import { insertEmployee } from "@tests/helpers/accounting-activation";
import { type Db } from "@tests/helpers/database";
import { createRampCompany } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

/** A Ramp company with an employee to reimburse and two expense accounts. */
async function createEmployee(db: Db) {
  const f = await createRampCompany(db);
  return {
    ...f,
    employeeId: await insertEmployee(f),
    accountA: f.account("supplies"),
    accountB: f.account("scrap")
  };
}

type Scope = Awaited<ReturnType<typeof createEmployee>>;

function draft(
  scope: Scope,
  remoteId: string,
  overrides: Partial<RampReimbursementDraft> = {}
): RampReimbursementDraft {
  return {
    companyId: scope.companyId,
    actorId: "system",
    reimbursementRemoteId: remoteId,
    employeeId: scope.employeeId,
    reference: `RAMP-REIMB-${remoteId}`,
    currencyCode: "USD",
    exchangeRate: 1,
    amount: 25,
    reimbursementDate: "2026-09-11",
    postingDate: "2026-09-12",
    lines: [
      {
        accountId: scope.accountA,
        costCenterId: null,
        projectId: null,
        amount: 25,
        description: "Reimbursement expense"
      }
    ],
    payout: null,
    ...overrides
  };
}

async function readLines({ db, companyId }: Scope, reimbursementRowId: string) {
  return db
    .selectFrom("reimbursementLine")
    .select([
      "id",
      "accountId",
      "amount",
      "description",
      "sequence",
      "costCenterId",
      "projectId"
    ])
    .where("reimbursementId", "=", reimbursementRowId)
    .where("companyId", "=", companyId)
    .orderBy("sequence")
    .execute();
}

describe("Ramp reimbursement import (Postgres)", () => {
  test("creates a Draft with its imported coding lines", async ({ db }) => {
    const employee = await createEmployee(db);
    const { companyId } = employee;
    const remoteId = crypto.randomUUID();
    const created = await createRampReimbursement(
      db,
      draft(employee, remoteId)
    );
    expect(created.created).toBe(true);
    expect(created.status).toBe("Draft");
    expect(created.readableId).toMatch(/^REIMB-/);

    const header = await db
      .selectFrom("reimbursement")
      .selectAll()
      .where("id", "=", created.reimbursementRowId)
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow();
    expect(header.status).toBe("Draft");
    expect(header.integration).toBe("ramp");
    expect(header.employeeId).toBe(employee.employeeId);
    expect(header.reference).toBe(`RAMP-REIMB-${remoteId}`);
    expect(header.journalId).toBeNull();
    expect(header.postedAt).toBeNull();

    const lines = await readLines(employee, created.reimbursementRowId);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      accountId: employee.accountA,
      amount: 25,
      sequence: 0
    });
  });

  test("records a Ramp-paid payout intent on the mapping instead of settling", async ({
    db
  }) => {
    const employee = await createEmployee(db);
    const { companyId } = employee;
    const remoteId = crypto.randomUUID();
    const created = await createRampReimbursement(
      db,
      draft(employee, remoteId, {
        payout: {
          rampPaymentId: `reimbursement-payment:${remoteId}`,
          paidAt: "2026-09-12",
          bankAccountId: "bank-fixture",
          amount: 25,
          currencyCode: "USD",
          exchangeRate: 1
        }
      })
    );
    const mapping = await db
      .selectFrom("externalIntegrationMapping")
      .select("metadata")
      .where("companyId", "=", companyId)
      .where("integration", "=", "ramp")
      .where("entityType", "=", RAMP_REIMBURSEMENT_ENTITY_TYPE)
      .where("externalId", "=", remoteId)
      .executeTakeFirstOrThrow();
    expect(mapping.metadata).toMatchObject({
      rampPaymentId: `reimbursement-payment:${remoteId}`,
      paidAt: "2026-09-12",
      bankAccountId: "bank-fixture",
      exchangeRate: 1
    });
    // Still Draft: an already-paid reimbursement is not auto-posted.
    const header = await db
      .selectFrom("reimbursement")
      .select("status")
      .where("id", "=", created.reimbursementRowId)
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow();
    expect(header.status).toBe("Draft");
  });

  test("serializes concurrent imports on the tenant-scoped reimbursement key", async ({
    connect,
    db
  }) => {
    const pooled = await connect({ maxConnections: 4 });
    const employee = await createEmployee(db);
    const { companyId } = employee;
    const remoteId = crypto.randomUUID();
    const [first, second] = await Promise.all([
      createRampReimbursement(pooled, draft(employee, remoteId)),
      createRampReimbursement(pooled, draft(employee, remoteId))
    ]);
    expect(second.reimbursementRowId).toBe(first.reimbursementRowId);
    expect([first.created, second.created].sort()).toEqual([false, true]);

    const [headers, mappings] = await Promise.all([
      db
        .selectFrom("reimbursement")
        .select("id")
        .where("companyId", "=", companyId)
        .where("reference", "=", `RAMP-REIMB-${remoteId}`)
        .execute(),
      db
        .selectFrom("externalIntegrationMapping")
        .select("id")
        .where("companyId", "=", companyId)
        .where("integration", "=", "ramp")
        .where("entityType", "=", RAMP_REIMBURSEMENT_ENTITY_TYPE)
        .where("externalId", "=", remoteId)
        .execute()
    ]);
    expect(headers).toHaveLength(1);
    expect(mappings).toHaveLength(1);
  });

  test("rolls back the header and the mapping on a mid-write line failure", async ({
    db
  }) => {
    const employee = await createEmployee(db);
    const { companyId } = employee;
    const remoteId = crypto.randomUUID();
    await expect(
      createRampReimbursement(
        db,
        draft(employee, remoteId, {
          lines: [
            {
              accountId: `acct_missing_${crypto.randomUUID()}`,
              costCenterId: null,
              projectId: null,
              amount: 25,
              description: "Unknown account"
            }
          ]
        })
      )
    ).rejects.toThrow();

    const [headers, mappings] = await Promise.all([
      db
        .selectFrom("reimbursement")
        .select("id")
        .where("companyId", "=", companyId)
        .where("reference", "=", `RAMP-REIMB-${remoteId}`)
        .execute(),
      db
        .selectFrom("externalIntegrationMapping")
        .select("id")
        .where("companyId", "=", companyId)
        .where("externalId", "=", remoteId)
        .execute()
    ]);
    expect(headers).toEqual([]);
    expect(mappings).toEqual([]);
  });

  test("leaves a reviewer's edits intact when the same Ramp payload re-syncs", async ({
    db
  }) => {
    const employee = await createEmployee(db);
    const { companyId } = employee;
    const remoteId = crypto.randomUUID();
    const first = await createRampReimbursement(db, draft(employee, remoteId));
    const originalLines = await readLines(employee, first.reimbursementRowId);
    const editedLineId = originalLines[0]!.id;

    // A reviewer re-codes the imported line, changes its amount, and adds a
    // second coding line — then the hourly sweep runs again.
    await db
      .updateTable("reimbursementLine")
      .set({
        accountId: employee.accountB,
        amount: 15,
        description: "Re-coded by a human"
      })
      .where("id", "=", editedLineId)
      .where("companyId", "=", companyId)
      .execute();
    const addedLine = await db
      .insertInto("reimbursementLine")
      .values({
        reimbursementId: first.reimbursementRowId,
        companyId: companyId,
        accountId: employee.accountA,
        costCenterId: null,
        projectId: null,
        description: "Added by a human",
        amount: 10,
        sequence: 1,
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .updateTable("reimbursement")
      .set({ reference: "Edited by a human", notes: "keep me" })
      .where("id", "=", first.reimbursementRowId)
      .where("companyId", "=", companyId)
      .execute();

    const before = await readLines(employee, first.reimbursementRowId);

    // Same Ramp id, DIFFERENT payload — the provider "corrected" its coding.
    const second = await createRampReimbursement(
      db,
      draft(employee, remoteId, {
        amount: 99,
        reference: `RAMP-REIMB-${remoteId}`,
        lines: [
          {
            accountId: employee.accountA,
            costCenterId: null,
            projectId: null,
            amount: 99,
            description: "Provider correction"
          }
        ]
      })
    );
    expect(second.created).toBe(false);
    expect(second.reimbursementRowId).toBe(first.reimbursementRowId);

    const after = await readLines(employee, first.reimbursementRowId);
    // Compare IDS, not only values: a delete-then-reinsert would reproduce
    // the same values under new ids and must fail here.
    expect(after).toEqual(before);
    expect(after.map((line) => line.id)).toEqual([editedLineId, addedLine.id]);

    const header = await db
      .selectFrom("reimbursement")
      .select(["amount", "reference", "notes", "status"])
      .where("id", "=", first.reimbursementRowId)
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow();
    expect(header).toEqual({
      amount: 25,
      reference: "Edited by a human",
      notes: "keep me",
      status: "Draft"
    });
  });
});
