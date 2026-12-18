// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  faker,
  form,
  type Made,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  changeNoticeAffectedItemValidator,
  changeNoticeNewPartValidator,
  changeNoticeValidator,
  methodMaterialValidator
} from "~/modules/items/items.models";
import type { Context } from "../../context.ts";
import { laterDate } from "../made-up.ts";
import { Part } from "./part.ts";

type ChangeNoticeInput = TestFormInput<typeof changeNoticeValidator>;
type NewPartInput = TestFormInput<typeof changeNoticeNewPartValidator>;

const newChangeNotice = form<ChangeNoticeInput>("changeNotice");
// One modal, two forms: its change type decides which one it shows.
const newPart = form<NewPartInput>("changeNotice.affectedItem");
const existingItem = form<
  TestFormInput<typeof changeNoticeAffectedItemValidator>
>("changeNotice.affectedItem");
const material =
  form<TestFormInput<typeof methodMaterialValidator>>("method.material");

/** The stages a notice is advanced through before it can be released. */
const stagesBeforeRelease = [
  "Start",
  "Engineering Complete",
  "Implementation"
] as const;

async function create({ app, ui }: Context, input: ChangeNoticeInput = {}) {
  await app.goto("/x/change-notice/new");
  const entered = await ui.save(newChangeNotice, {
    name: unique(faker.commerce.productName()),
    reasonForChange: faker.lorem.sentence(),
    description: faker.lorem.sentence(),
    priority: any,
    dueDate: laterDate(),
    ...input
  });
  return {
    id: await ui.recordId("items/change-notice"),
    entered
  };
}

export class ChangeNotice extends TestRecord<Made<typeof create>, Context> {
  static readonly recordName = "changeNotice";
  static readonly create = create;

  private get details() {
    return `/x/items/change-notice/${this.made.id}/details`;
  }

  private affected(affectedId: string) {
    return `/x/items/change-notice/${this.made.id}/${affectedId}/details`;
  }

  /** The affected item the modal opened once it was added. */
  private async openedItem() {
    // Only an affected item's own page has its method.
    await this.ui.sees(/^Bill of Process/);
    return this.ui.recordId(`items/change-notice/${this.made.id}`);
  }

  /** Adds a part that does not exist yet, made in house unless `input`
   *  says otherwise. It is a part only once the notice is released. */
  async addNewPart(input: Omit<NewPartInput, "changeType"> = {}) {
    const { ui } = this;
    await this.app.goto(this.details);
    await ui.press("Add Affected Item");
    const entered = await ui.save(newPart, {
      changeType: "New Part",
      readableId: unique("NP").replace(" ", "-"),
      name: faker.commerce.productName(),
      replenishmentSystem: "Make",
      itemTrackingType: "Inventory",
      ...input
    });
    const affectedId = await this.openedItem();
    const readableId = entered.readableId ?? "";
    // The line's heading links to the part it made.
    await ui.press(readableId);
    const made = bindRecord(
      Part,
      {
        id: await ui.recordId("part"),
        readableId,
        entered: {
          id: readableId,
          name: entered.name,
          replenishmentSystem: entered.replenishmentSystem
        }
      },
      this.context
    );
    return { affectedId, part: made };
  }

  /** Adds a new version of the method of `assembly`, a part made in house. */
  async addVersionOf(assembly: { readableId: string }) {
    await this.app.goto(this.details);
    await this.ui.press("Add Affected Item");
    await this.ui.save(existingItem, {
      changeType: "Version",
      itemId: assembly.readableId
    });
    return { affectedId: await this.openedItem() };
  }

  /** Puts `component` on the bill of material the affected item drafts. */
  async addMaterial(affectedId: string, component: { readableId: string }) {
    await this.app.goto(this.affected(affectedId));
    await this.ui.press("Add Item");
    await this.ui.save(material, {
      itemId: component.readableId,
      quantity: faker.number.int({ min: 1, max: 10 })
    });
  }

  /** Advances it through each stage and releases it. */
  async release() {
    const { ui } = this;
    await this.app.goto(this.details);
    for (const stage of stagesBeforeRelease) {
      await ui.press(`Advance to ${stage}`, { saves: true });
    }
    await ui.press("Release");
    await ui.press("Confirm & release", { saves: true });
  }

  /** What its pages must show. */
  readonly assert = {
    hasStatus: async (status: string) => {
      await this.app.goto(this.details);
      await this.ui.status().sees(status);
    },

    /** The affected item's page shows these: its change type's badge,
     *  its cards. */
    itemShows: async (affectedId: string, ...texts: (string | RegExp)[]) => {
      await this.app.goto(this.affected(affectedId));
      await this.ui.sees(...texts);
    },

    /** The affected item's page has no card to set a cutover from a
     *  part it supersedes. */
    supersedesNothing: async (affectedId: string) => {
      await this.app.goto(this.affected(affectedId));
      await this.ui.lacks("Part Supersession");
    },

    /** The bill of material the affected item drafts lists `component`. */
    hasMaterial: async (
      affectedId: string,
      component: { readableId: string }
    ) => {
      await this.app.goto(this.affected(affectedId));
      await this.ui.sees(component.readableId);
    }
  };
}
