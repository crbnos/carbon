// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { type Browser, type Context, mesPage } from "../../context.ts";
import type { Operator } from "../users/operator.ts";

const exactly = (text: string) =>
  new RegExp(`${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

/**
 * Turns the MES terminal in `at` into a console, from the menu of its signed-in
 * user, and pins `operator` in with their PIN. The page it shows stays open.
 */
export async function startConsole({ ui, page }: Browser, operator: Operator) {
  await ui.named("Account: ").click();
  await page.getByRole("menuitemcheckbox", { name: "Console Mode" }).click();
  // The item keeps its menu open to show the switch; the menu holds the
  // pointer until it closes.
  await page.keyboard.press("Escape");
  const pinIn = page.getByRole("dialog", { name: "Operator" });
  // The avatar's initials come first in the row's name.
  await pinIn.getByRole("button", { name: exactly(operator.name) }).click();
  // The PIN box takes focus once a person is picked.
  await page.keyboard.type(operator.pin);
  await expect(pinIn).toBeHidden();
}

/** The Help sheet of a console in `at`, on the page it shows. */
export function helpSheet({ ui, page }: Browser) {
  const sheet = ui.in("dialog", "Call for help");
  return {
    /** Opens it with its shortcut, as an operator with no free hand does. */
    async open() {
      await page.keyboard.press("Alt+KeyH");
      await expect(
        page.getByRole("dialog", { name: "Call for help" })
      ).toBeVisible();
    },
    /** Raises a call for `reason`, a reason that calls for a person. */
    async call(reason: string) {
      await sheet.press(reason, { saves: true });
    },
    /** Takes back the operator's call for `reason`. */
    async cancel(reason: string) {
      await sheet.press(`Cancel the help call for ${reason}`, { saves: true });
    },
    assert: {
      /** It offers these reasons, and none of `not`. */
      offers: async (
        reasons: string[],
        { not = [] }: { not?: string[] } = {}
      ) => {
        await sheet.sees(...reasons);
        if (not.length > 0) await sheet.lacks(...not);
      },
      /** Under Your calls, it shows `progress` for the operator's call. */
      showsCall: async (reason: string, progress: string | RegExp) => {
        await sheet.in("listitem", { holding: reason }).sees(reason, progress);
      },
      /** The operator has no call open. */
      hasNoCalls: async () => {
        await sheet.lacks("Your calls");
      }
    }
  };
}

/** Acknowledges the active call `caller` made, from the MES Help calls board
 *  in `at`, as the person who goes to them. */
export async function acknowledge({ app, ui }: Browser, caller: string) {
  await app.goto(mesPage("/x/help-calls"));
  await ui
    .in("listitem", { holding: caller })
    .press("Acknowledge", { saves: true });
}

/**
 * Another screen of the person signed in at `of`: a browser of its own that
 * holds their session as it is now, so a console that `of` becomes later
 * leaves this one as it was.
 */
export async function anotherScreen(
  of: Browser & { browser: Context["browser"] }
) {
  const at = await of.browser.new();
  await at.page.context().addCookies(await of.page.context().cookies());
  at.signedIn = true;
  return at;
}
