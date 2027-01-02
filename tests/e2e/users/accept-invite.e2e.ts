// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("users.accept-invite", () => {
  // Someone else signed in where the invite is opened (a shared machine, an
  // admin trying the link) is signed out, and the invited person joins. The
  // one signed in there is another invitee, in a browser of their own: the
  // test's user stays signed in for the tests after it.
  test("an invite opened where someone else is signed in signs them out, and joining signs the invited person in", async ({
    carbon
  }) => {
    const [first, second] = [
      await carbon.employee.create(),
      await carbon.employee.create()
    ];
    // The first invitee joins, then opens the second one's invite there.
    const shared = await first.join();
    const { page } = await second.join(shared);

    await page.goto("/x?account=profile");
    await expect(page.getByRole("textbox", { name: "First Name" })).toHaveValue(
      second.entered.firstName ?? ""
    );
    // The link is spent: opening it again as its invitee returns them to the
    // app instead of showing the invite.
    await page.goto(await second.inviteLink());
    await expect
      .poll(() => new URL(page.url()).pathname, {
        message: "the spent invite did not return the invitee to the app"
      })
      .toMatch(/^\/x(\/|$)/);
  });

  // The inviter sends the invite, and the invitee joins in a browser of their
  // own: the inviter stays signed in and sees them join.
  test("an invited person joins from the mailed link, and the inviter sees them active", async ({
    carbon,
    page,
    ui
  }) => {
    const person = await carbon.employee.create();
    const them = await person.join();

    await them.app.goto("/x?account=profile");
    await expect(
      them.page.getByRole("textbox", { name: "First Name" })
    ).toHaveValue(person.entered.firstName ?? "");
    await page.goto("/x/users/employees");
    await ui.in("row", { holding: person.name }).sees("Active");
  });
});
