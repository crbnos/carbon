// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { onboard, signUp } from "../records/onboarding.ts";
import { test } from "../test.ts";

/** The industries a demo template is offered for: those with a dataset. */
const DEMO_INDUSTRIES = [
  "Robotics OEM",
  "Precision Manufacturing",
  "Motor Assembly",
  "Aerospace & Satellite",
  "Defense & Unmanned Systems"
];

test.describe("users.sign-up", () => {
  // Someone with no account signs up with the code mailed to them, and sets
  // their first company up from a demo of their industry.
  test("a new person signs up with a mailed code and starts a company from an industry's demo", async ({
    carbon
  }) => {
    test.setTimeout(300_000);
    const { page, ui, app } = await carbon.someoneElse();
    const email = `${crypto.randomUUID().slice(0, 8)}@example.com`;
    await signUp(page, { app, ui }, email);

    await onboard({ app, ui }, async () => {
      await ui.sees("I don't need data");
      await ui.press("Use a demo template");
      await ui.press("Next");
      await ui.sees(...DEMO_INDUSTRIES);
      await ui.press("Robotics OEM");
      await ui.press("Next", { saves: true });
    });
    await expect
      .poll(() => new URL(page.url()).pathname, { timeout: 120_000 })
      .toMatch(/^\/x(\/|$)/);
  });
});
