// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  defineRecord,
  expect,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { kanbanValidator } from "~/modules/inventory/inventory.models";
import { stockTransfer } from "./stock-transfer.ts";

type KanbanInput = TestFormInput<typeof kanbanValidator>;

export const kanbanForm = form<KanbanInput>("kanban");

/** A kanban of `part`, which the item picker lists by its part ID. */
export type NewKanban = Omit<KanbanInput, "itemId"> & {
  part: { readableId: string };
};

/** A card that reorders a part: bought, made, or moved between two storage
 *  units of the user's location. */
export const kanban = defineRecord({
  name: "kanban",

  async create(
    { app, ui },
    { part, replenishmentSystem, ...input }: NewKanban
  ) {
    await app.goto("/x/inventory/kanbans/new");
    // The system first: it decides which fields follow, and the item then
    // fills them from its own defaults.
    const entered = await ui.save(kanbanForm, {
      replenishmentSystem,
      itemId: part.readableId,
      ...input
    });
    // The list opens at the user's location, with the part's kanbans under it.
    await app.goto(`/x/inventory/kanbans?search=${part.readableId}`);
    await ui.named(/^KB\d+$/).click();
    return {
      id: await ui.recordId("inventory/kanbans"),
      part,
      entered
    };
  },

  actions: (kanban, context) => {
    const { app, ui } = context;
    return {
      async edit(input: Omit<KanbanInput, "itemId">) {
        await app.goto(`/x/inventory/kanbans/${kanban.id}`);
        await ui.save(kanbanForm, input);
      },
      /** What scanning its card does: opens the stock transfer it starts. */
      async scan() {
        await app.goto(`/api/kanban/${kanban.id}`);
        // The scan page sends the browser on with window.location once the
        // app is idle, so the transfer's page may not have started loading.
        let id = "";
        await expect
          .poll(
            async () =>
              (id = await ui.recordId("stock-transfer").catch(() => "")),
            { message: "the scan opened no stock transfer", timeout: 30_000 }
          )
          .not.toBe("");
        return bindRecord(stockTransfer, { id }, context);
      },
      assert: {
        /**
         * What its To storage unit will hold once the open transfers into it
         * arrive, as the list shows it. A change of stock is checked against
         * the level by a background job, so the list is read again until it
         * shows `quantity`.
         */
        async hasProjected(quantity: number) {
          await expect(async () => {
            await app.goto(
              `/x/inventory/kanbans?search=${kanban.part.readableId}`
            );
            await ui.sees(new RegExp(`Projected ${quantity}$`));
          }).toPass({ timeout: 30_000 });
        }
      }
    };
  }
});
