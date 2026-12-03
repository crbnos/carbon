// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A pinned console operator's client signs its own token: the vitest config
// gives this file the local stack's anon key and JWT secret (`AS_A_USER`).
import { getUserScopedClient } from "@carbon/auth/client.server";
import { type Company, seed } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

/** A console operator of the company: a `user` row and a membership, no auth.users row. */
async function consoleOperator(company: Company) {
  // A user id is a uuid (the token's `auth.uid()`); the email names the run.
  const operatorId = crypto.randomUUID();
  await seed(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values({
        id: operatorId,
        email: `${testId()}@console.internal`,
        firstName: "Console",
        lastName: "Operator",
        isConsoleOperator: true
      })
      .execute();
    await trx
      .insertInto("userToCompany")
      .values({
        userId: operatorId,
        companyId: company.companyId,
        role: "employee"
      })
      .execute();
  });
  return operatorId;
}

describe("a pinned console operator's client", () => {
  test("reads and writes through PostgREST as the operator", async ({
    company
  }) => {
    const operatorId = await consoleOperator(company);
    const client = await getUserScopedClient(operatorId);

    const locations = await client
      .from("location")
      .select("id")
      .eq("companyId", company.companyId)
      .order("id");
    expect(locations.error).toBeNull();
    expect(locations.data).toEqual([
      { id: company.locationId },
      { id: company.otherLocationId }
    ]);

    const request = await client
      .from("materialRequest")
      .insert({
        companyId: company.companyId,
        locationId: company.locationId,
        createdBy: operatorId
      })
      .select("createdBy")
      .single();
    expect(request.error).toBeNull();
    expect(request.data).toEqual({ createdBy: operatorId });
  });

  test("is held to the operator's row rules, not the service role's", async ({
    company
  }) => {
    const operatorId = await consoleOperator(company);
    const client = await getUserScopedClient(operatorId);

    // `materialRequest` lets a person create only their own request.
    const someoneElse = await client
      .from("materialRequest")
      .insert({
        companyId: company.companyId,
        locationId: company.locationId,
        createdBy: crypto.randomUUID()
      })
      .select("id")
      .single();
    expect(someoneElse.error?.code).toBe("42501");
  });
});
