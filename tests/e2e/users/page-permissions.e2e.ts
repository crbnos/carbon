// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, form, type TestFormInput } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import type { employeeValidator } from "~/modules/users/users.models";
import { test } from "../test.ts";

const access = form<TestFormInput<typeof employeeValidator>>("employee.access");

/** Each level of a page's row, checked or not, as the grid shows them. */
async function expectLevels(
  page: Page,
  row: string,
  levels: Record<"View" | "Create" | "Update" | "Delete", boolean>
) {
  for (const [level, checked] of Object.entries(levels)) {
    await expect(
      page.getByRole("checkbox", { name: `${row}: ${level}`, exact: true })
    ).toBeChecked({ checked });
  }
}

test.describe("users.page-permissions", () => {
  // Access is a level per page: each column adds an action, unchecking one
  // drops to the level below it, and a column's heading sets every page of
  // its module.
  test("an employee type keeps the level set on each page", async ({
    carbon,
    page
  }) => {
    const type = await carbon.employeeType.create([
      // The column's heading, with no other module open.
      "Purchasing",
      "View",
      "Purchasing",
      "Inventory",
      "Receipts: Delete",
      "Receipts: Update"
    ]);

    await type.open();
    await page.getByRole("button", { name: "Inventory", exact: true }).click();
    await expectLevels(page, "Receipts", {
      View: true,
      Create: true,
      Update: false,
      Delete: false
    });
    await expectLevels(page, "Shipments", {
      View: false,
      Create: false,
      Update: false,
      Delete: false
    });
    await page.getByRole("button", { name: "Purchasing", exact: true }).click();
    for (const row of ["Suppliers", "Purchase Orders"]) {
      await expectLevels(page, row, {
        View: true,
        Create: false,
        Update: false,
        Delete: false
      });
    }
  });

  // A person holds their type's levels unless one of their own overrides it.
  test("a person shows their type's levels as inherited and keeps an override of their own", async ({
    carbon,
    page,
    ui
  }) => {
    const type = await carbon.employeeType.create([
      "Inventory",
      "Receipts: View"
    ]);
    const person = await carbon.employee.create({ employeeType: type.name });

    await page.goto(`/x/users/employees/${person.id}`);
    await ui.idle();
    await ui.press("Inventory");
    await expectLevels(page, "Receipts", {
      View: true,
      Create: false,
      Update: false,
      Delete: false
    });
    await ui.press("Shipments: Create");
    await ui.sees("Override");
    await ui.save(access, { employeeType: type.name });

    await page.goto(`/x/users/employees/${person.id}`);
    await ui.idle();
    await ui.press("Inventory Override");
    await expectLevels(page, "Shipments", {
      View: true,
      Create: true,
      Update: false,
      Delete: false
    });
    await expect(
      page.getByRole("button", { name: "Role default", exact: true })
    ).toHaveCount(1);
  });

  // A key's Select all stops at Edit on Accounting: no key deletes postings.
  test("an API key given every module holds full access, except Delete on Accounting", async ({
    carbon,
    page
  }) => {
    const full = { View: true, Create: true, Update: true, Delete: true };
    const key = await carbon.apiKey.create(["Select all", "Inventory"], () =>
      expectLevels(page, "Receipts", full)
    );

    await key.open();
    await page.getByRole("button", { name: "Inventory", exact: true }).click();
    await expectLevels(page, "Receipts", {
      View: true,
      Create: true,
      Update: true,
      Delete: true
    });
    await page.getByRole("button", { name: "Accounting", exact: true }).click();
    await expectLevels(page, "Journal Entries", {
      View: true,
      Create: true,
      Update: true,
      Delete: false
    });
  });

  // What a person may open is decided on every request from their role: the
  // admin changes it, and the person's next page follows.
  test("a person opens only the pages their role grants, and a change to the role reaches them", async ({
    carbon
  }) => {
    const type = await carbon.employeeType.create([
      "Inventory",
      "Receipts: View"
    ]);
    const person = await carbon.employee.create({ employeeType: type.name });
    const them = await person.join();
    // A refused page answers 403 where it was asked for (the ERP's in-place
    // refusal), so the URL alone does not say it opened.
    const opens = async (path: string) => {
      const response = await them.page.goto(path);
      return (
        response?.ok() === true && new URL(them.page.url()).pathname === path
      );
    };
    expect(await opens("/x/inventory/receipts")).toBe(true);
    expect(await opens("/x/inventory/shipments")).toBe(false);

    await type.change(["Inventory", "Shipments: View"]);
    expect(await opens("/x/inventory/shipments")).toBe(true);

    await type.change(["Inventory", "Receipts: View"]);
    expect(await opens("/x/inventory/receipts")).toBe(false);
  });
});
