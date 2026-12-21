// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Adding or removing stock from the MES (Add Inventory, Remove Inventory, a
// delivery's Add stock) needs Edit on Inventory → Quantities, the ERP's own
// rule for the adjustment posting. The MES screens alone are not enough.

import { getSessionFlash } from "@carbon/auth/session.server";
import { action as adjust } from "@mes/routes/x+/adjustment";
import { ADJUST_INVENTORY_GATE } from "@mes/services/inventory.service";
import { interceptErpPostings } from "@tests/helpers/erp-postings";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";
import { postingPermissions } from "~/modules/postings.server";

let erp: ReturnType<typeof interceptErpPostings>;
beforeAll(() => {
  erp = interceptErpPostings();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const MES = { module: "Mes", page: null, level: "View" } as const;

/** Where the action sends the person, and the toast it carries, or "answered" when it ran. */
async function adjustAs(
  headers: Record<string, string>,
  fields: Record<string, string> = {}
) {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  try {
    await adjust({
      request: new Request("http://mes.test/x/adjustment", {
        method: "POST",
        headers,
        body
      }),
      params: {},
      context: {}
    } as unknown as Parameters<typeof adjust>[0]);
    return "answered";
  } catch (thrown) {
    if (!(thrown instanceof Response)) throw thrown;
    const cookie = thrown.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const flash = await getSessionFlash(
      new Request("http://mes.test", { headers: { Cookie: cookie } })
    );
    return {
      location: thrown.headers.get("Location"),
      toast: flash?.result.message
    };
  }
}

test.for([
  ["only the MES screens", [MES]],
  [
    "View on Quantities",
    [MES, { module: "Inventory", page: "inventory.quantities", level: "View" }]
  ]
] as const)(
  "a person with %s cannot add or remove stock",
  async ([, grants], { company }) => {
    const { headers } = await employeeSession(company, [...grants]);
    expect(await adjustAs(headers)).toEqual({
      location: "/x",
      toast: "Access Denied"
    });
  }
);

// The ERP checks the caller's own permission only when MES sends their
// credential: the service role passes every check.
test("a person with Edit on Quantities adjusts stock as themselves", async ({
  company
}) => {
  const { headers, userId } = await employeeSession(company, [
    MES,
    { module: "Inventory", page: "inventory.quantities", level: "Edit" }
  ]);
  const adjustment = {
    itemId: "item-1",
    locationId: "location-1",
    entryType: "Positive Adjmt.",
    quantity: "2"
  };
  expect(await adjustAs(headers, adjustment)).toBe("answered");
  expect(
    erp.sentFor(company.companyId).map(({ name, caller }) => ({
      name,
      mode: caller?.mode,
      userId: caller?.userId
    }))
  ).toEqual([{ name: "post-inventory-adjustment", mode: "caller", userId }]);
});

test("the MES asks for the level the ERP's adjustment posting checks", () => {
  expect(ADJUST_INVENTORY_GATE).toEqual(
    postingPermissions["post-inventory-adjustment"]
  );
});
