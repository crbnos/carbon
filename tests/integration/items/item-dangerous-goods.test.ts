// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What `setItemDangerousGoods` leaves in `itemDangerousGoods` for each of its
// three states, what a new revision gets, and what a shipment reads before and
// after it posts.

import { getDangerousGoodsOfLines } from "@packages/lib/src/shipment-dangerous-goods.server";
import { type Company, unwrap } from "@tests/helpers/company";
import { shipSalesOrder, stockPart } from "@tests/helpers/documents";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import type { z } from "zod";
import type { itemDangerousGoodsValidator } from "~/modules/items/items.models";
import * as items from "~/modules/items/items.server";

type DangerousGood = Extract<
  z.input<typeof itemDangerousGoodsValidator>,
  { classification: "Dangerous Goods" }
>;

/** UN1263 Paint, class 3, PG II: what `paint()` saves and a shipment reads. */
const PAINT = {
  unNumber: "UN1263",
  properShippingName: "Paint",
  technicalName: null,
  hazardClass: "3",
  compatibilityGroup: null,
  subsidiaryHazards: [] as string[],
  packingGroup: "II",
  limitedQuantity: false,
  marinePollutant: false
};

/** The item classified as that paint: `paint(itemId, { ...overrides })`. */
const paint = (
  itemId: string,
  overrides: Partial<DangerousGood> = {}
): DangerousGood => ({
  itemId,
  classification: "Dangerous Goods",
  ...PAINT,
  ...overrides
});

const classificationOf = (company: Company, itemId: string) =>
  company.db
    .selectFrom("itemDangerousGoods")
    .select([
      "regulated",
      "unNumber",
      "properShippingName",
      "technicalName",
      "hazardClass",
      "compatibilityGroup",
      "subsidiaryHazards",
      "packingGroup",
      "limitedQuantity",
      "marinePollutant"
    ])
    .where("itemId", "=", itemId)
    .execute();

/** The fields `createRevision` is given, as the New Revision form reads them. */
const itemFields = (company: Company, itemId: string) =>
  company.db
    .selectFrom("item")
    .select([
      "id",
      "companyId",
      "readableId",
      "name",
      "type",
      "replenishmentSystem",
      "defaultMethodType",
      "itemTrackingType",
      "unitOfMeasureCode",
      "description",
      "sourcingType",
      "thumbnailPath",
      "mpn",
      "modelUploadId",
      "looseKit",
      "operatorPicksScrapReplacement"
    ])
    .where("id", "=", itemId)
    .executeTakeFirstOrThrow();

// The system, so the permission gate passes: what refuses is the operation.
describe("an item's dangerous goods classification", () => {
  test("keeps every element of a dangerous good, the subsidiary hazards in the given order", async ({
    as,
    company
  }) => {
    const result = await items.setItemDangerousGoods(
      as.system(),
      paint(company.partId, {
        unNumber: "UN2029",
        properShippingName: "Hydrazine, anhydrous",
        technicalName: "hydrazine",
        hazardClass: "8",
        subsidiaryHazards: ["6.1", "3"],
        packingGroup: "I",
        marinePollutant: true
      })
    );

    expect(result).toBeOk({
      itemId: company.partId,
      classification: "Dangerous Goods"
    });
    expect(await classificationOf(company, company.partId)).toEqual([
      {
        regulated: true,
        unNumber: "UN2029",
        properShippingName: "Hydrazine, anhydrous",
        technicalName: "hydrazine",
        hazardClass: "8",
        compatibilityGroup: null,
        subsidiaryHazards: ["6.1", "3"],
        packingGroup: "I",
        limitedQuantity: false,
        marinePollutant: true
      }
    ]);
  });

  // A UN number left on a row that says "not dangerous goods" could print.
  test("keeps no detail when the item becomes Not Dangerous Goods", async ({
    as,
    company
  }) => {
    unwrap(
      await items.setItemDangerousGoods(as.system(), paint(company.partId))
    );

    const result = await items.setItemDangerousGoods(as.system(), {
      itemId: company.partId,
      classification: "Not Dangerous Goods"
    });

    expect(result).toBeOk({
      itemId: company.partId,
      classification: "Not Dangerous Goods"
    });
    expect(await classificationOf(company, company.partId)).toEqual([
      {
        regulated: false,
        unNumber: null,
        properShippingName: null,
        technicalName: null,
        hazardClass: null,
        compatibilityGroup: null,
        subsidiaryHazards: [],
        packingGroup: null,
        limitedQuantity: false,
        marinePollutant: false
      }
    ]);
  });

  test("has no row when the item goes back to Not Assessed", async ({
    as,
    company
  }) => {
    unwrap(
      await items.setItemDangerousGoods(as.system(), paint(company.partId))
    );

    const result = await items.setItemDangerousGoods(as.system(), {
      itemId: company.partId,
      classification: "Not Assessed"
    });

    expect(result).toBeOk({
      itemId: company.partId,
      classification: "Not Assessed"
    });
    expect(await classificationOf(company, company.partId)).toEqual([]);
  });

  // A revision is the same product. The copy is its own row.
  test("gives a new revision its own copy of the classification", async ({
    as,
    company
  }) => {
    unwrap(
      await items.setItemDangerousGoods(as.system(), paint(company.partId))
    );

    const revision = unwrap(
      await items.createRevision(as.system(), {
        item: await itemFields(company, company.partId),
        revision: "B"
      })
    );

    expect(await classificationOf(company, revision.id)).toEqual([
      { regulated: true, ...PAINT }
    ]);

    // A change to the revision does not reach the one it was made from.
    unwrap(
      await items.setItemDangerousGoods(
        as.system(),
        paint(revision.id, { packingGroup: "III" })
      )
    );

    expect({
      source: await classificationOf(company, company.partId),
      revision: await classificationOf(company, revision.id)
    }).toEqual({
      source: [{ regulated: true, ...PAINT }],
      revision: [{ regulated: true, ...PAINT, packingGroup: "III" }]
    });
  });

  test("writes nothing for an item of another company", async ({
    as,
    otherCompany
  }) => {
    const result = await items.setItemDangerousGoods(
      as.system(),
      paint(otherCompany.partId)
    );

    expect(result).toBeRefused({ category: "notFound" });
    expect(await classificationOf(otherCompany, otherCompany.partId)).toEqual(
      []
    );
  });
});

describe("the dangerous goods of a shipment's lines", () => {
  const line = (id: string, itemId: string | null) => ({ id, itemId });

  test("gives a Draft shipment the classification of each dangerous goods line, and no other line", async ({
    as,
    client,
    company
  }) => {
    unwrap(
      await items.setItemDangerousGoods(as.system(), paint(company.partId))
    );
    unwrap(
      await items.setItemDangerousGoods(as.system(), {
        itemId: company.assemblyId,
        classification: "Not Dangerous Goods"
      })
    );

    const result = await getDangerousGoodsOfLines(client, {
      companyId: company.companyId,
      shipmentId: `${company.prefix}-shipment`,
      status: "Draft",
      lines: [
        line("line-paint", company.partId),
        line("line-paint-again", company.partId),
        line("line-not-dangerous", company.assemblyId),
        line("line-not-assessed", company.serviceId),
        line("line-no-item", null)
      ]
    });

    expect(result).toEqual({
      data: { "line-paint": PAINT, "line-paint-again": PAINT },
      error: null
    });
  });

  // The ids are read in groups, so the last group must not be dropped.
  test("finds the dangerous goods line of a shipment with more items than one read holds", async ({
    as,
    client,
    company
  }) => {
    unwrap(
      await items.setItemDangerousGoods(as.system(), paint(company.partId))
    );

    const result = await getDangerousGoodsOfLines(client, {
      companyId: company.companyId,
      shipmentId: `${company.prefix}-shipment`,
      status: "Draft",
      lines: [
        ...Array.from({ length: 120 }, (_, index) =>
          line(`line-${index}`, `${company.prefix}-no-such-item-${index}`)
        ),
        line("line-last", company.partId)
      ]
    });

    expect(result).toEqual({ data: { "line-last": PAINT }, error: null });
  });

  // What shipped is the copy taken at posting, not what the item says now.
  test("gives a Posted shipment nothing from the item when it has no copy", async ({
    as,
    client,
    company
  }) => {
    unwrap(
      await items.setItemDangerousGoods(as.system(), paint(company.partId))
    );

    const result = await getDangerousGoodsOfLines(client, {
      companyId: company.companyId,
      shipmentId: `${company.prefix}-shipment`,
      status: "Posted",
      lines: [line("line-paint", company.partId)]
    });

    expect(result).toEqual({ data: {}, error: null });
  });

  test("gives a Posted shipment the copy made when it posted, and no copy of another shipment", async ({
    as,
    client,
    company,
    db
  }) => {
    unwrap(
      await items.setItemDangerousGoods(as.system(), paint(company.partId))
    );
    // Two shipments of 4 of the part, each posted by the app's own posting.
    await stockPart(company, 8);
    const shipmentId = await shipSalesOrder(company, "1");
    await shipSalesOrder(company, "2");
    // The item changes after both shipments posted.
    unwrap(
      await items.setItemDangerousGoods(
        as.system(),
        paint(company.partId, { packingGroup: "I" })
      )
    );
    const shipped = await db
      .selectFrom("shipmentLine")
      .select("id")
      .where("shipmentId", "=", shipmentId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();

    const result = await getDangerousGoodsOfLines(client, {
      companyId: company.companyId,
      shipmentId,
      status: "Posted",
      lines: []
    });

    expect(result).toEqual({ data: { [shipped.id]: PAINT }, error: null });
  });

  test("does not read the items of another company", async ({
    as,
    client,
    company,
    otherCompany
  }) => {
    unwrap(
      await items.setItemDangerousGoods(as.system(), paint(company.partId))
    );

    const result = await getDangerousGoodsOfLines(client, {
      companyId: otherCompany.companyId,
      shipmentId: `${company.prefix}-shipment`,
      status: "Draft",
      lines: [line("line-paint", company.partId)]
    });

    expect(result).toEqual({ data: {}, error: null });
  });
});
