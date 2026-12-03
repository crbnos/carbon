// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  defineRecord,
  faker,
  form,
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
import { part } from "./part.ts";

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

export const changeNotice = defineRecord({
  name: "changeNotice",

  async create({ app, ui }: Context, input: ChangeNoticeInput = {}) {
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
  },

  actions: (notice, context) => {
    const { app, ui } = context;
    const details = `/x/items/change-notice/${notice.id}/details`;
    const affected = (affectedId: string) =>
      `/x/items/change-notice/${notice.id}/${affectedId}/details`;

    /** The affected item the modal opened once it was added. */
    const openedItem = async () => {
      // Only an affected item's own page has its method.
      await ui.sees(/^Bill of Process/);
      return ui.recordId(`items/change-notice/${notice.id}`);
    };

    return {
      /** Adds a part that does not exist yet, made in house unless `input`
       *  says otherwise. It is a part only once the notice is released. */
      async addNewPart(input: Omit<NewPartInput, "changeType"> = {}) {
        await app.goto(details);
        await ui.press("Add Affected Item");
        const entered = await ui.save(newPart, {
          changeType: "New Part",
          readableId: unique("NP").replace(" ", "-"),
          name: faker.commerce.productName(),
          replenishmentSystem: "Make",
          itemTrackingType: "Inventory",
          ...input
        });
        const affectedId = await openedItem();
        const readableId = entered.readableId ?? "";
        // The line's heading links to the part it made.
        await ui.press(readableId);
        const made = bindRecord(
          part,
          {
            id: await ui.recordId("part"),
            readableId,
            entered: {
              id: readableId,
              name: entered.name,
              replenishmentSystem: entered.replenishmentSystem
            }
          },
          context
        );
        return { affectedId, part: made };
      },

      /** Adds a new version of the method of `assembly`, a part made in house. */
      async addVersionOf(assembly: { readableId: string }) {
        await app.goto(details);
        await ui.press("Add Affected Item");
        await ui.save(existingItem, {
          changeType: "Version",
          itemId: assembly.readableId
        });
        return { affectedId: await openedItem() };
      },

      /** Puts `component` on the bill of material the affected item drafts. */
      async addMaterial(affectedId: string, component: { readableId: string }) {
        await app.goto(affected(affectedId));
        await ui.press("Add Item");
        await ui.save(material, {
          itemId: component.readableId,
          quantity: faker.number.int({ min: 1, max: 10 })
        });
      },

      /** Advances it through each stage and releases it. */
      async release() {
        await app.goto(details);
        for (const stage of stagesBeforeRelease) {
          await ui.press(`Advance to ${stage}`, { saves: true });
        }
        await ui.press("Release");
        await ui.press("Confirm & release", { saves: true });
      },

      /** What its pages must show. */
      assert: {
        async hasStatus(status: string) {
          await app.goto(details);
          await ui.status().sees(status);
        },

        /** The affected item's page shows these: its change type's badge,
         *  its cards. */
        async itemShows(affectedId: string, ...texts: (string | RegExp)[]) {
          await app.goto(affected(affectedId));
          await ui.sees(...texts);
        },

        /** The affected item's page has no card to set a cutover from a
         *  part it supersedes. */
        async supersedesNothing(affectedId: string) {
          await app.goto(affected(affectedId));
          await ui.lacks("Part Supersession");
        },

        /** The bill of material the affected item drafts lists `component`. */
        async hasMaterial(
          affectedId: string,
          component: { readableId: string }
        ) {
          await app.goto(affected(affectedId));
          await ui.sees(component.readableId);
        }
      }
    };
  }
});
