// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type Made,
  type RecordContext,
  TestRecord
} from "@carbon/testing/helpers";
import { mesPage } from "../../context.ts";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** From the picking schedule, for the only operation of `job` with parts to pick. */
async function create(
  { app, ui }: RecordContext,
  { job }: { job: { readableId: string } }
) {
  await app.goto(`/x/picking-list/schedule?search=${job.readableId}`);
  await ui.press(`Select ${job.readableId}`);
  await ui.press("Generate Picking List 1", { saves: true });
  return { id: await ui.recordId("picking-list") };
}

/** The parts a job's operation needs, to be brought to it. */
export class PickingList extends TestRecord<Made<typeof create>> {
  static readonly recordName = "pickingList";
  static readonly create = create;

  private get page() {
    return `/x/picking-list/${this.made.id}/details`;
  }

  private get onTheFloor() {
    return mesPage(`/x/picking/${this.made.id}`);
  }

  /** Picks the first line not picked yet. */
  async pick() {
    await this.app.goto(this.page);
    await this.ui.press("Pick", { saves: true });
  }

  /** Puts the first line picked back. */
  async unpick() {
    await this.app.goto(this.page);
    await this.ui.press("Unpick", { saves: true });
  }

  /** Finishes it in the MES, accepting what is still unpicked if asked. */
  async finishInMes() {
    const { ui } = this;
    await this.app.goto(this.onTheFloor);
    await ui.press("Finish", { saves: true });
    await ui.sees("Finish with material unpicked?");
    await ui.in("dialog").press("Acknowledge & finish", { saves: true });
  }

  /** Picks what the first line needs from the lot `batch`. */
  async pickLot(batch: string) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("Scan");
    await ui.in("dialog").press("Select");
    await ui.in("dialog", { holding: batch }).press("Pick", { saves: true });
  }

  /** Puts what was picked of the lot `batch` back. */
  async unpickLot(batch: string) {
    await this.app.goto(this.page);
    await this.ui.press(`Unpick ${batch}`, { saves: true });
  }

  readonly assert = {
    /** Its first line is picked from these storage units, as it lists them. */
    picksFrom: async (storageUnits: string) => {
      await this.app.goto(this.page);
      await this.ui.sees(storageUnits);
    },
    /** The lot picker of its first tracked line has no lot to offer. */
    offersNoLot: async () => {
      const { ui } = this;
      await this.app.goto(this.page);
      await ui.press("Scan");
      await ui.in("dialog").press("Select");
      await ui.in("dialog").sees("No available tracked entities found");
    },
    /** A pick of its first line is refused, saying `refusal`. */
    cannotPick: async (refusal: string) => {
      await this.app.goto(this.page);
      await this.ui.press("Pick", { saves: true });
      await this.ui.sees(refusal);
    },
    /** Marking its first line short at `quantity` is refused, saying
     *  `refusal`, and the dialog keeps what was typed. */
    cannotMarkShort: async (quantity: number, refusal: string) => {
      const { ui } = this;
      await this.app.goto(this.page);
      await ui.press("Short");
      await ui.in("dialog").type("Picked quantity (EA)", quantity);
      await ui.in("dialog").press("Mark Short", { saves: true });
      await ui.sees(refusal);
      await ui.in("dialog").shows({ quantity });
    },
    /** The MES refuses to pick `item`, saying `refusal`. */
    cannotPickInMes: async (item: string, refusal: string) => {
      await this.app.goto(this.onTheFloor);
      await this.ui.press(`Pick ${item}`, { saves: true });
      await this.ui.sees(refusal);
    },
    /** The MES refuses to mark `item` short at `quantity`, saying `refusal`,
     *  and the dialog keeps what was typed. */
    cannotMarkShortInMes: async (
      item: string,
      quantity: number,
      refusal: string
    ) => {
      const { ui } = this;
      await this.app.goto(this.onTheFloor);
      await ui.press(`Mark ${item} short`);
      await ui.in("dialog").type("Picked quantity (EA)", quantity);
      await ui.in("dialog").press("Mark Short", { saves: true });
      await ui.sees(refusal);
      await ui.in("dialog").shows({ quantity });
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    },
    /** The MES refuses to finish it, naming the one of `items` still unpicked. */
    cannotFinishInMes: async (items: string[]) => {
      await this.app.goto(this.onTheFloor);
      await this.ui.press("Finish", { saves: true });
      await this.ui.sees(
        new RegExp(
          `^Can't finish — still unpicked: (${items.map(escaped).join("|")})$`
        )
      );
    },
    /** A line shows `quantity` of its picked material gone back to stock;
     *  0 for none. */
    hasReturned: async (quantity: number) => {
      await this.app.goto(this.page);
      if (quantity === 0) await this.ui.lacks(/^Returned \d/);
      else await this.ui.sees(`Returned ${quantity}`);
    }
  };
}
