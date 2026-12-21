// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import type { Browser } from "../context.ts";
import { test } from "../test.ts";

/** Chooses another face on the person's page. The picker opens on the current
 *  one, which it does not save again. */
async function chooseAvatar(
  { page, ui }: Pick<Browser, "page" | "ui">,
  person: { id: string }
) {
  await page.goto(`/x/person/${person.id}/details`);
  await ui.idle();
  await ui.press("Choose avatar");
  await ui.press("Face 2");
  await ui.press("Save");
}

test.describe("users.person-photo", () => {
  // The controls on a person's page once saved to whoever was signed in.
  test("an avatar chosen on a person's page is that person's, and a viewer changes only their own", async ({
    carbon,
    page,
    ui
  }) => {
    const type = await carbon.employeeType.create([
      "People",
      "Employees: View"
    ]);
    const person = await carbon.employee.create({ employeeType: type.name });
    const coworker = await carbon.employee.create({ employeeType: type.name });
    const them = await person.join();

    await chooseAvatar({ page, ui }, person);
    await ui.sees("Updated avatar");
    // Without an avatar the page shows their initials, which have no source.
    await expect(
      page.getByRole("img", { name: person.name, exact: true }).first()
    ).toHaveAttribute("src", /\/file\/avatar\//);

    await chooseAvatar(them, person);
    await them.ui.sees("Updated avatar");

    await chooseAvatar(them, coworker);
    await them.ui.sees("You do not have permission to do this");
  });
});
