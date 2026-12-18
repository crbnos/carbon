// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { mesPage } from "../context.ts";
import { test } from "../test.ts";

test.describe("users.mes-page-permissions", () => {
  // Each MES menu entry is a page of the MES module: a role without one does
  // not see it in the menu, its URL refuses them, and `/x` opens the first
  // screen they may see.
  test("a person sees only the MES screens their role grants and lands on the first one", async ({
    carbon
  }) => {
    // A new role starts with every MES screen: uncheck the two to hide.
    const type = await carbon.employeeType.create([
      "MES",
      "Schedule: View",
      "Jobs: View"
    ]);
    const person = await carbon.employee.create({ employeeType: type.name });
    const them = await person.join();
    const rail = them.page.getByRole("navigation");

    await them.page.goto(mesPage("/x"));
    await expect(them.page).toHaveURL(/\/x\/assigned$/);
    await expect(
      rail.getByRole("link", { name: "Assigned", exact: true })
    ).toBeVisible();
    await expect(
      rail.getByRole("link", { name: "Jobs", exact: true })
    ).toHaveCount(0);
    await expect(
      rail.getByRole("link", { name: "Schedule", exact: true })
    ).toHaveCount(0);

    await them.page.goto(mesPage("/x/jobs"));
    await expect(them.page).not.toHaveURL(/\/x\/jobs$/);
  });

  // With no MES page at all there is no screen to land on.
  test("a person with no MES screen sees that none is shared with them", async ({
    carbon
  }) => {
    const type = await carbon.employeeType.create([
      "MES",
      "Select all in MES",
      "Inventory",
      "Receipts: View"
    ]);
    const person = await carbon.employee.create({ employeeType: type.name });
    const them = await person.join();

    await them.page.goto(mesPage("/x"));
    await expect(
      them.page.getByText("No MES screens are shared with you", {
        exact: false
      })
    ).toBeVisible();
  });
});
