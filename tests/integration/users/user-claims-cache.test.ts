// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A user's claims in a company, through the Redis cache that holds one field
// per company under each user.

import {
  clearClaims,
  getPermissionCacheKey,
  getUserClaims
} from "@carbon/auth/users.server";
import type { Database } from "@carbon/database";
import { redis } from "@carbon/kv";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

type Module = Database["public"]["Enums"]["module"];
type Level = Database["public"]["Enums"]["permissionLevel"];

/** `userId` as an employee of `company`, granted `module` at `level`. */
function employ(
  company: Company,
  userId: string,
  module: Module,
  level: Level
) {
  const { companyId } = company;
  const typeId = `${company.prefix}-${userId}`;
  // Rows as they are, without the groups the triggers would add for them.
  return seed(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("userToCompany")
      .values({ userId, companyId, role: "employee" })
      .execute();
    await trx
      .insertInto("employeeType")
      .values({ id: typeId, name: typeId, companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({ id: userId, companyId, employeeTypeId: typeId, active: true })
      .execute();
    await trx
      .insertInto("permission")
      .values({ companyId, userId, module, level, createdBy: USER })
      .execute();
  });
}

describe("getUserClaims", () => {
  test("never answers one company or user with another's claims", async ({
    company,
    otherCompany
  }) => {
    const pat = `${company.prefix}-pat`;
    const kim = `${company.prefix}-kim`;
    await seed(company, (trx) =>
      trx
        .insertInto("user")
        .values(
          [pat, kim].map((id) => ({
            id,
            email: `${id}@example.com`,
            firstName: "Claims",
            lastName: "Test"
          }))
        )
        .execute()
    );
    await employ(company, pat, "Parts", "View");
    await employ(otherCompany, pat, "Sales", "Edit");
    await employ(company, kim, "Sales", "Edit");

    try {
      const patOurs = await getUserClaims(pat, company.companyId);
      expect(patOurs.permissions["parts.parts"]?.view).toEqual([
        company.companyId
      ]);

      // Pat's claims in our company are cached now.
      const patTheirs = await getUserClaims(pat, otherCompany.companyId);
      expect(patTheirs.permissions["sales.quotes"]?.update).toEqual([
        otherCompany.companyId
      ]);
      expect(patTheirs.permissions["parts.parts"]?.view).toEqual([]);

      const kimOurs = await getUserClaims(kim, company.companyId);
      expect(kimOurs.permissions["sales.quotes"]?.update).toEqual([
        company.companyId
      ]);
      expect(kimOurs.permissions["parts.parts"]?.view).toEqual([]);

      expect((await redis.hkeys(getPermissionCacheKey(pat))).sort()).toEqual(
        [company.companyId, otherCompany.companyId].sort()
      );
    } finally {
      await clearClaims([pat, kim]);
    }
  });
});
