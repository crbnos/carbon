// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, form, type RecordContext } from "@carbon/testing/helpers";

const deliveryDateCheck = form<{ deliveryDateControl?: string }>(
  "settings.deliveryDateControl"
);
const leasePolicy = form<{ leaseShortTermExpedient?: boolean }>(
  "settings.leasePolicy"
);

/** What the company's settings pages set. Each is the whole company's, so a
 *  test that changes one puts it back as the company had it. */
export function companySettings({ app, ui }: RecordContext) {
  const production = "/x/settings/production";
  const inventory = "/x/settings/inventory";

  /** Picks `choice` in the settings card saved by `form`, and saves it. */
  const choose = async (
    form:
      | "settings.incompletePickingListPolicy"
      | "settings.returnPickedMaterialTiming",
    label: string,
    choice: string
  ) => {
    await app.goto(inventory);
    await ui.form(form).choose(label, choice);
    await ui.form(form).submit();
  };

  return {
    /** Turns strict backflush on or off: a material is drawn only from its
     *  Pull From storage unit, which must hold enough. */
    async strictBackflush(on: boolean) {
      await app.goto("/x/settings/items");
      await ui.sees(on ? "Strict backflush is off" : "Strict backflush is on");
      await ui.press("Strict backflush", { saves: true });
      await ui.sees(on ? "Strict backflush is on" : "Strict backflush is off");
    },
    /** Turns console (shared-station) mode on. The signed-in person gets a
     *  console PIN, shown once; it is closed unread. */
    async enableConsoleMode() {
      await app.goto("/x/settings/people");
      await ui.sees("Console mode is disabled");
      await ui.press("Console Mode", { saves: true });
      await ui.press("Done");
      await ui.sees("Console mode is enabled");
    },
    /** Turns console (shared-station) mode off again. */
    async disableConsoleMode() {
      await app.goto("/x/settings/people");
      await ui.sees("Console mode is enabled");
      await ui.press("Console Mode", { saves: true });
      await ui.sees("Console mode is disabled");
    },
    /** Which promised dates a sales order line is warned about, for an
     *  item that sets no check of its own. A new company checks none. */
    async checkDeliveryDatesBy(check: "None" | "Lead Time") {
      await app.goto("/x/settings/sales");
      await ui.save(deliveryDateCheck, { deliveryDateControl: check });
    },
    /** Turns the short-term lease expedient on or off; a new company has it
     *  on. */
    async leaseShortTermExpedient(on: boolean) {
      await app.goto("/x/settings/accounting");
      await ui.save(leasePolicy, { leaseShortTermExpedient: on });
    },
    /** Turns pre-selecting tracked material in the MES on or off. */
    async preselectMaterial(on: boolean) {
      await app.goto(production);
      await ui.sees(
        on ? "Operators start on the Scan tab" : "Material is pre-selected"
      );
      await ui.press("Pre-select material", { saves: true });
    },
    /** What the MES does when an operator finishes a pick with material left. */
    async finishIncompletePicks(
      policy: "Warn but allow" | "Block with an error"
    ) {
      await choose(
        "settings.incompletePickingListPolicy",
        "Finishing an incomplete pick",
        policy
      );
    },
    /** Blocks picking more untracked stock than there is, or allows it. A new
     *  company allows it. */
    async blockPicksBeyondStock(on: boolean) {
      const [before, after] = on
        ? ["allowed", "blocked"]
        : ["blocked", "allowed"];
      await app.goto(inventory);
      await ui.sees(`Picks beyond stock are ${before}`);
      await ui.press("Picking more than is in stock", { saves: true });
      await ui.sees(`Picks beyond stock are ${after}`);
    },
    /** When material picked to a work center and not used goes back. */
    async returnPickedMaterial(
      timing: "At job completion" | "At operation completion"
    ) {
      await choose(
        "settings.returnPickedMaterialTiming",
        "Returning unused picked material",
        timing
      );
    },
    assert: {
      /** Sense, the machine monitor, asks for what it needs to install. */
      async asksToInstallSense() {
        await app.goto("/x/settings/integrations/sense");
        await ui.sees(
          "API key",
          "Environment",
          "Production",
          "Staging",
          "Minimum state (seconds)"
        );
        await expect(ui.named("Install")).toBeEnabled();
      },
      /** The production settings page says whether material is pre-selected. */
      async preselectsMaterial(on: boolean) {
        await app.goto(production);
        await ui.sees(
          on ? "Material is pre-selected" : "Operators start on the Scan tab"
        );
      },
      /** The accounting settings page is open on the short-term lease
       *  expedient, `on` or off. */
      async showsLeaseExpedient(on: boolean) {
        await ui
          .form("settings.leasePolicy")
          .shows({ leaseShortTermExpedient: on });
      },
      /** The inventory settings page shows these choices as saved. */
      async hasInventoryChoices(choices: {
        finishIncompletePicks?: string;
        returnPickedMaterial?: string;
      }) {
        await app.goto(inventory);
        await ui
          .form("settings.incompletePickingListPolicy")
          .sees(choices.finishIncompletePicks);
        await ui
          .form("settings.returnPickedMaterialTiming")
          .sees(choices.returnPickedMaterial);
      }
    }
  };
}
