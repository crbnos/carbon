// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { expectRefusal } from "@carbon/testing/result";
import {
  type ServiceCompany,
  createServiceCompany
} from "@tests/helpers/service-job";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { registerCustomerAsset } from "~/modules/service/service.server";

function callerService(f: ServiceCompany) {
  const client = getTestServiceRoleClient();
  if (!client) throw new Error("This test needs the local stack");
  return createServiceContext({
    actor: { type: "system", onBehalfOf: "system" },
    company: { id: f.companyId, groupId: f.groupId },
    caller: client as never,
    system: () => client as never,
    pg: () => f.db,
    kv: () => {
      throw new Error("The operation takes no kv");
    }
  });
}

test("a customer of another company cannot own a registered asset", async ({
  db
}) => {
  const otherCompany = await createServiceCompany(db);
  const company = await createServiceCompany(db);
  // No stock: an item with unserialized stock cannot become Serial.
  const { itemId } = await company.addStockedItem("pump", {
    quantity: 0,
    unitCost: 70
  });
  await db
    .updateTable("item")
    .set({ itemTrackingType: "Serial" })
    .where("id", "=", itemId)
    .execute();

  const result = await registerCustomerAsset(callerService(company), {
    itemId,
    serialNumber: "SN-1",
    customerId: otherCompany.customerId
  });

  expect(expectRefusal(result).category).toBe("notFound");
  const rows = await db
    .selectFrom("customerAsset")
    .select("id")
    .where("customerId", "=", otherCompany.customerId)
    .execute();
  expect(rows).toEqual([]);
});
