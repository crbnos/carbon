// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  expect,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { kanbanValidator } from "~/modules/inventory/inventory.models";
import { erpPage } from "../../context.ts";
import { Job } from "../production/job.ts";
import { StockTransfer } from "./stock-transfer.ts";

type KanbanInput = TestFormInput<typeof kanbanValidator>;

export const kanbanForm = form<KanbanInput>("kanban");

/** A kanban of `part`, which the item picker lists by its part ID. */
export type NewKanban = Omit<KanbanInput, "itemId"> & {
  part: { readableId: string };
};

async function create(
  { app, ui }: RecordContext,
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
}

/** A card that reorders a part: bought, made, or moved between two storage
 *  units of the user's location. */
export class Kanban extends TestRecord<Made<typeof create>> {
  static readonly recordName = "kanban";
  static readonly create = create;

  async edit(input: Omit<KanbanInput, "itemId">) {
    await this.app.goto(`/x/inventory/kanbans/${this.made.id}`);
    await this.ui.save(kanbanForm, input);
  }

  /** The path of the link its card's code holds, on the ERP. */
  async cardLink() {
    return `/api/kanban/${this.made.id}`;
  }

  /** The link its Start card's code holds. */
  async startCardLink() {
    return erpPage(`/api/kanban/start/${this.made.id}`);
  }

  /** The link its Complete card's code holds. */
  async completeCardLink() {
    return erpPage(`/api/kanban/complete/${this.made.id}`);
  }

  /** What scanning its card from a Carbon page does: opens the stock
   *  transfer it starts. */
  async scan() {
    await this.app.goto(await this.cardLink());
    return this.openedTransfer();
  }

  /** Scans the card of a Make kanban that does not release its jobs, from
   *  a Carbon page: opens the draft job it makes. */
  async scanForJob() {
    await this.app.goto(await this.cardLink());
    let id = "";
    await expect
      .poll(async () => (id = await this.ui.recordId("job").catch(() => "")), {
        message: "the scan opened no job",
        timeout: 30_000
      })
      .not.toBe("");
    return bindRecord(
      Job,
      { id, readableId: await this.ui.title(), entered: {} },
      this.context
    );
  }

  /** Replenish, on the page a card scanned with a phone's camera opens:
   *  opens the stock transfer it starts. */
  async confirmScan() {
    await this.ui.press("Replenish");
    return this.openedTransfer();
  }

  private async openedTransfer() {
    // The scan page sends the browser on with window.location once the
    // app is idle, so the transfer's page may not have started loading.
    let id = "";
    await expect
      .poll(
        async () =>
          (id = await this.ui.recordId("stock-transfer").catch(() => "")),
        { message: "the scan opened no stock transfer", timeout: 30_000 }
      )
      .not.toBe("");
    return bindRecord(StockTransfer, { id }, this.context);
  }

  readonly assert = {
    /**
     * What its To storage unit will hold once the open transfers into it
     * arrive, as the list shows it. A change of stock is checked against
     * the level by a background job, so the list is read again until it
     * shows `quantity`.
     */
    hasProjected: async (quantity: number) => {
      await expect(async () => {
        await this.app.goto(
          `/x/inventory/kanbans?search=${this.made.part.readableId}`
        );
        await this.ui.sees(new RegExp(`Projected ${quantity}$`));
      }).toPass({ timeout: 30_000 });
    }
  };
}
