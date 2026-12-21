// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The one reader of what a label prints. Run as the service role, as the print
// queue and an employee's label run it, its own company filters are all that
// keep another company's rows out.
import type { Database } from "@carbon/database";
import { loadProductLabelItems } from "@packages/lib/src/item-print-facts.server";
import { loadPackingSlipDocument } from "@packages/lib/src/packing-slip-document.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keyCaller } from "@tests/helpers/callers";
import {
  type Company,
  USER,
  createEmployee,
  seedBatch
} from "@tests/helpers/company";
import { shipSalesOrder } from "@tests/helpers/documents";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { DataType } from "~/modules/shared/types";

/** The print queue's reader: the service role for both. */
const queue = (client: SupabaseClient<Database>) => ({
  client,
  role: null,
  serviceRole: client
});

/** An employee who may see receipts and shipments, but not Parts. */
const NO_PARTS_VIEW = [
  { module: "Inventory", page: "inventory.receipts", level: "View" },
  { module: "Inventory", page: "inventory.shipments", level: "View" }
] as const;

/** A part of `company` with one Text, User and Customer field set on it. */
async function partWithFields(
  company: Company,
  values: { text: string; user: string; customer: string },
  item: { trackingType?: "Inventory" | "Serial" | "Batch"; revision?: string }
) {
  const { prefix, companyId } = company;
  const ids = {
    item: `${prefix}-label-item`,
    readableId: "LBL-100",
    text: `${prefix}-cfText`,
    user: `${prefix}-cfUser`,
    customer: `${prefix}-cfCustomer`
  };
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: ids.item,
        readableId: ids.readableId,
        revision: item.revision ?? "0",
        name: "Label part",
        type: "Part",
        itemTrackingType: item.trackingType ?? "Inventory",
        replenishmentSystem: "Make",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("customField")
      .values(
        (
          [
            [ids.text, DataType.Text],
            [ids.user, DataType.User],
            [ids.customer, DataType.Customer]
          ] as const
        ).map(([id, dataTypeId]) => ({
          id,
          name: id,
          table: "part",
          dataTypeId,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("part")
      .values({
        id: ids.readableId,
        companyId,
        customFields: JSON.stringify({
          [ids.text]: values.text,
          [ids.user]: values.user,
          [ids.customer]: values.customer,
          // A field since deleted: its value stays on the part.
          [`${prefix}-cfDeleted`]: "stale"
        }),
        createdBy: USER
      })
      .execute();
  });
  return ids;
}

/** A tracked entity of `company`; `itemId` null leaves the item to `sourceDocumentId`. */
async function trackedEntity(
  company: Company,
  entity: {
    id: string;
    readableId: string | null;
    quantity: number;
    itemId: string | null;
    sourceDocument: string;
    sourceDocumentId: string;
    sourceDocumentReadableId: string;
    expirationDate?: string;
  }
) {
  await seedBatch(company, (trx) =>
    trx
      .insertInto("trackedEntity")
      .values({
        ...entity,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return entity.id;
}

describe("loadProductLabelItems", () => {
  test("prints no label for another company's tracked entity", async ({
    client,
    company,
    otherCompany
  }) => {
    const ours = await trackedEntity(company, {
      id: `${company.prefix}-unit`,
      readableId: "LOT-A",
      quantity: 2,
      itemId: company.partId,
      sourceDocument: "Item",
      sourceDocumentId: company.partId,
      sourceDocumentReadableId: `${company.prefix}-PART`
    });
    const theirs = await trackedEntity(otherCompany, {
      id: `${otherCompany.prefix}-unit`,
      readableId: "LOT-B",
      quantity: 2,
      itemId: otherCompany.partId,
      sourceDocument: "Item",
      sourceDocumentId: otherCompany.partId,
      sourceDocumentReadableId: `${otherCompany.prefix}-PART`
    });

    const labels = await loadProductLabelItems(queue(client), {
      companyId: company.companyId,
      trackedEntityIds: [ours, theirs]
    });

    expect(labels.map((label) => label.trackedEntityId)).toEqual([ours]);
  });

  test("names a user, customer or field only from this company", async ({
    client,
    company,
    otherCompany
  }) => {
    const outsider = await createEmployee(otherCompany);
    const insider = await createEmployee(company);
    const ours = await partWithFields(
      company,
      { text: "Keep dry", user: insider, customer: company.customerId },
      {}
    );
    // The same part number in the other company, with its own values.
    await partWithFields(
      otherCompany,
      { text: "Keep cold", user: outsider, customer: otherCompany.customerId },
      {}
    );
    const unitId = await trackedEntity(company, {
      id: `${company.prefix}-unit`,
      readableId: "J-001-01",
      quantity: 1,
      itemId: ours.item,
      sourceDocument: "Item",
      sourceDocumentId: ours.item,
      sourceDocumentReadableId: "LBL-100"
    });

    const [label] = await loadProductLabelItems(queue(client), {
      companyId: company.companyId,
      trackedEntityIds: [unitId]
    });
    expect(label?.customFields).toEqual({
      [ours.text]: "Keep dry",
      [ours.user]: "Test Employee",
      [ours.customer]: `${company.prefix} customer`
    });
  });

  test("prints a user or customer of another company as blank", async ({
    client,
    company,
    otherCompany
  }) => {
    const outsider = await createEmployee(otherCompany);
    const ours = await partWithFields(
      company,
      { text: "", user: outsider, customer: otherCompany.customerId },
      {}
    );
    const unitId = await trackedEntity(company, {
      id: `${company.prefix}-unit`,
      readableId: "J-001-01",
      quantity: 1,
      itemId: ours.item,
      sourceDocument: "Item",
      sourceDocumentId: ours.item,
      sourceDocumentReadableId: "LBL-100"
    });

    const [label] = await loadProductLabelItems(queue(client), {
      companyId: company.companyId,
      trackedEntityIds: [unitId]
    });
    expect(label?.customFields).toEqual({
      [ours.text]: "",
      [ours.user]: "",
      [ours.customer]: ""
    });
  });

  test("never prints another company's values for a part of the same number", async ({
    client,
    company,
    otherCompany
  }) => {
    const itemId = `${company.prefix}-bare-item`;
    const textField = `${company.prefix}-cfBareText`;
    // Our part has no type row; the other company's row of the same number
    // carries a value under our field's id, so only its company filter hides it.
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: itemId,
          readableId: "LBL-300",
          revision: "0",
          name: "Bare part",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Make",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("customField")
        .values({
          id: textField,
          name: textField,
          table: "part",
          dataTypeId: DataType.Text,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    await seedBatch(otherCompany, (trx) =>
      trx
        .insertInto("part")
        .values({
          id: "LBL-300",
          companyId: otherCompany.companyId,
          customFields: JSON.stringify({ [textField]: "Keep cold" }),
          createdBy: USER
        })
        .execute()
    );
    const unitId = await trackedEntity(company, {
      id: `${company.prefix}-unit`,
      readableId: "J-001-01",
      quantity: 1,
      itemId,
      sourceDocument: "Item",
      sourceDocumentId: itemId,
      sourceDocumentReadableId: "LBL-300"
    });

    const [label] = await loadProductLabelItems(queue(client), {
      companyId: company.companyId,
      trackedEntityIds: [unitId]
    });
    expect(label?.customFields).toEqual({});
  });

  test("prints the shelf-life type, the batch's expiry and a switched-off Yes/No field as No", async ({
    client,
    company
  }) => {
    const ours = await partWithFields(
      company,
      { text: "", user: "", customer: "" },
      { trackingType: "Batch" }
    );
    const yesNo = `${company.prefix}-cfYesNo`;
    await seedBatch(company, async (trx) => {
      // Defined for parts but absent from the row, as an unticked form saves it.
      await trx
        .insertInto("customField")
        .values({
          id: yesNo,
          name: yesNo,
          table: "part",
          dataTypeId: DataType.Boolean,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemShelfLife")
        .values({
          itemId: ours.item,
          mode: "Fixed Duration",
          days: 30,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const unitId = await trackedEntity(company, {
      id: `${company.prefix}-unit`,
      readableId: "LOT-A",
      quantity: 4,
      itemId: ours.item,
      sourceDocument: "Item",
      sourceDocumentId: ours.item,
      sourceDocumentReadableId: "LBL-100",
      expirationDate: "2027-01-10"
    });

    const [label] = await loadProductLabelItems(queue(client), {
      companyId: company.companyId,
      trackedEntityIds: [unitId]
    });
    expect(label).toMatchObject({
      expirationDate: "2027-01-10",
      shelfLifeType: "Fixed Shelf Life",
      customFields: {
        [ours.text]: "",
        [ours.user]: "",
        [ours.customer]: "",
        [yesNo]: "No"
      }
    });
  });

  test("prints an Inventory-tracked unit by its own shape: one as a serial, many as a batch", async ({
    client,
    company
  }) => {
    const one = await trackedEntity(company, {
      id: `${company.prefix}-one`,
      readableId: "J-001-01",
      quantity: 1,
      itemId: company.assemblyId,
      sourceDocument: "Job",
      sourceDocumentId: `${company.prefix}-job`,
      sourceDocumentReadableId: `${company.prefix}-ASSY`
    });
    const many = await trackedEntity(company, {
      id: `${company.prefix}-many`,
      readableId: "J-001-02",
      quantity: 5,
      itemId: company.assemblyId,
      sourceDocument: "Job",
      sourceDocumentId: `${company.prefix}-job`,
      sourceDocumentReadableId: `${company.prefix}-ASSY`
    });

    const labels = await loadProductLabelItems(queue(client), {
      companyId: company.companyId,
      trackedEntityIds: [one, many]
    });
    expect(
      labels.map(({ number, quantity, trackingType }) => ({
        number,
        quantity,
        trackingType
      }))
    ).toEqual([
      { number: "J-001-01", quantity: 1, trackingType: "Serial" },
      { number: "J-001-02", quantity: 5, trackingType: "Batch" }
    ]);
  });

  test("prints a Batch item's single unit as a batch, with its real revision", async ({
    client,
    company
  }) => {
    const ours = await partWithFields(
      company,
      { text: "", user: "", customer: "" },
      { trackingType: "Batch", revision: "A" }
    );
    // An Item-sourced entity names its item in `sourceDocumentId` only.
    const unitId = await trackedEntity(company, {
      id: `${company.prefix}-unit`,
      readableId: "LOT-A",
      quantity: 1,
      itemId: null,
      sourceDocument: "Item",
      sourceDocumentId: ours.item,
      sourceDocumentReadableId: "LBL-100.A"
    });

    const [label] = await loadProductLabelItems(queue(client), {
      companyId: company.companyId,
      trackedEntityIds: [unitId]
    });
    expect(label).toMatchObject({
      itemId: "LBL-100",
      revision: "A",
      number: "LOT-A",
      trackingType: "Batch"
    });
  });

  test("prints the unit id when the number is missing and the source's readable id when the item is missing", async ({
    client,
    company
  }) => {
    const unitId = await trackedEntity(company, {
      id: `${company.prefix}-unit`,
      readableId: null,
      quantity: 1,
      itemId: null,
      sourceDocument: "Receipt",
      sourceDocumentId: `${company.prefix}-receipt`,
      sourceDocumentReadableId: "RM-100"
    });

    const [label] = await loadProductLabelItems(queue(client), {
      companyId: company.companyId,
      trackedEntityIds: [unitId]
    });
    expect(label).toMatchObject({
      itemId: "RM-100",
      revision: "",
      number: unitId,
      trackingType: "Serial",
      customFields: {}
    });
  });
});

/** A unit of a part whose shelf life is Fixed Duration. */
async function shelfLifeUnit(company: Company) {
  const ours = await partWithFields(
    company,
    { text: "", user: "", customer: "" },
    { trackingType: "Batch" }
  );
  await seedBatch(company, (trx) =>
    trx
      .insertInto("itemShelfLife")
      .values({
        itemId: ours.item,
        mode: "Fixed Duration",
        days: 30,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return trackedEntity(company, {
    id: `${company.prefix}-unit`,
    readableId: "LOT-A",
    quantity: 4,
    itemId: ours.item,
    sourceDocument: "Item",
    sourceDocumentId: ours.item,
    sourceDocumentReadableId: "LBL-100"
  });
}

// Shelf life sits behind Parts view. An employee's label prints it anyway, so
// a label never depends on who prints it; an API key stays within its grants.
describe("who prints a label", () => {
  test("an employee without Parts view still prints the shelf-life type", async ({
    client,
    company
  }) => {
    const unitId = await shelfLifeUnit(company);
    const employee = await employeeSession(company, [...NO_PARTS_VIEW]);

    const [label] = await loadProductLabelItems(
      { client: employee.client, role: "employee", serviceRole: client },
      { companyId: company.companyId, trackedEntityIds: [unitId] }
    );
    expect(label?.shelfLifeType).toBe("Fixed Shelf Life");
  });

  test("a caller that is not an employee reads under its own permissions", async ({
    client,
    company
  }) => {
    const unitId = await shelfLifeUnit(company);
    const employee = await employeeSession(company, [...NO_PARTS_VIEW]);

    const [label] = await loadProductLabelItems(
      { client: employee.client, role: null, serviceRole: client },
      { companyId: company.companyId, trackedEntityIds: [unitId] }
    );
    expect(label?.shelfLifeType).toBe("");
  });
});

describe("loadPackingSlipDocument", () => {
  test("an employee and the queue print shelf life, a shipment-only API key cannot", async ({
    client,
    company
  }) => {
    const shipmentId = await shipSalesOrder(company);
    await seedBatch(company, (trx) =>
      trx
        .insertInto("itemShelfLife")
        .values({
          itemId: company.partId,
          mode: "Set on Receipt",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );

    // The clerk may not see Parts; the slip still prints the shelf-life type.
    const clerk = await employeeSession(company, [...NO_PARTS_VIEW]);

    const key = await keyCaller(company, { "inventory.shipments": "View" });
    const slip = {
      companyId: company.companyId,
      shipmentId,
      serviceRole: client
    };
    const [employee, queued, limited] = await Promise.all([
      loadPackingSlipDocument({
        ...slip,
        client: clerk.client,
        role: "employee"
      }),
      loadPackingSlipDocument({ ...slip, ...queue(client) }),
      loadPackingSlipDocument({ ...slip, client: key, role: null })
    ]);
    expect(employee.pdfProps.itemFacts?.[company.partId]?.shelfLifeType).toBe(
      "Entered At Receipt"
    );
    expect(queued.pdfProps.itemFacts).toEqual(employee.pdfProps.itemFacts);
    expect(
      limited.pdfProps.itemFacts?.[company.partId]?.shelfLifeType ?? ""
    ).toBe("");
  });
});
