// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  defineRecord,
  form,
  type RecordContext,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { storageUnitValidator } from "~/modules/inventory/inventory.models";

type StorageUnitInput = TestFormInput<typeof storageUnitValidator> & {
  /** A storage type it is, by name. */
  storageType?: string;
  /** The storage unit it is inside, by name: made from that unit's Add
   *  Child Storage Unit. */
  parent?: string;
};

const newStorageUnit =
  form<TestFormInput<typeof storageUnitValidator>>("storageUnit");

/** Opens a storage unit's own page from the list. */
async function openUnit({ app, ui }: RecordContext, name: string) {
  await app.goto(`/x/inventory/storage-units?search=${name}`);
  await ui.named(name).click();
}

export const storageUnit = defineRecord({
  name: "storageUnit",

  /** A storage unit at the user's location, which the form proposes. */
  async create(
    context: RecordContext,
    { storageType, parent, ...input }: StorageUnitInput = {}
  ) {
    const { app, ui } = context;
    let page = "/x/inventory/storage-units/new";
    if (parent) {
      await openUnit(context, parent);
      const parentId = await ui.recordId("inventory/storage-units");
      page += `?parentId=${parentId}`;
    }
    await app.goto(page);
    // A list of types: the form takes several.
    if (storageType)
      await ui.form("storageUnit").choose("Storage Types", storageType);
    const entered = await ui.save(newStorageUnit, {
      name: unique("Bin"),
      ...input
    });
    return { name: entered.name ?? "", entered };
  },

  actions: (unit, context) => ({
    assert: {
      /** Its form shows these values. */
      async shows(values: TestFormInput<typeof storageUnitValidator>) {
        await openUnit(context, unit.name);
        await context.ui.form("storageUnit").shows(values);
      },
      /** Its form says why its stock is left out of planning. */
      async isNonNettable(reason: string) {
        await openUnit(context, unit.name);
        await context.ui.form("storageUnit").sees(reason);
      }
    }
  })
});

/** A row of a storage units CSV: a cell left out is blank. */
export interface StorageUnitRow {
  id: string;
  name: string;
  location: string;
  nonNettable?: "yes" | "no";
}

/** Storage units made or changed from a CSV, through the list's Import: the
 *  importer takes two rows at least. Returns the first. */
export const storageUnitImport = defineRecord({
  name: "storageUnitImport",

  async create(
    context: RecordContext,
    row: StorageUnitRow,
    ...others: StorageUnitRow[]
  ) {
    const { app, ui } = context;
    const csv = [
      "Unique ID,Name,Location,Non-nettable",
      ...[row, ...others].map((each) =>
        [each.id, each.name, each.location, each.nonNettable ?? ""].join(",")
      )
    ].join("\n");
    await app.goto("/x/inventory/storage-units");
    await ui.press("Table actions");
    await ui.press("Import Storage Units CSV");
    await ui.in("dialog").attach("Choose a CSV file", {
      name: "storage-units.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv)
    });
    // The columns map by their headers; the location by its name.
    await ui.in("dialog").press("Next");
    await ui.in("dialog").press("Confirm Import", { saves: true });
    await ui.sees("Every row was imported successfully.");
    const { name } = row;
    return {
      unit: bindRecord(storageUnit, { name, entered: { name } }, context)
    };
  },

  actions: () => ({ assert: {} })
});
