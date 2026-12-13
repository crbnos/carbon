// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the line asks for, read back to decide whether a bill of materials
// needs a part: a request for an item the job does not list is off the BOM.
// The fixture company's time zone is New York (UTC-5 in January), so a day's
// first instant is 05:00 UTC.

import {
  type Company,
  createJob,
  unwrap,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  getMaterialRequestSummary,
  getMaterialRequests
} from "~/modules/inventory/inventory.server";

const VIEW = { "inventory.pickingLists": ["view"] } as const;
const RANGE = { from: "2026-01-05", to: "2026-01-06" };

type Request = {
  key: string;
  createdAt: string;
  job: { operationId: string; materialId: string };
  itemId?: string;
  onBom?: boolean;
  quantity?: number;
  note?: string;
  locationId?: string;
  status?: "Open" | "Resolved" | "Dismissed";
  deliveredQuantity?: number;
  resolvedAt?: string;
};

/** Two jobs building the fixture's assembly, a bolt neither lists, and the
 *  requests the line raised around 5 and 6 January. */
async function raiseRequests(f: Company) {
  const boltId = `${f.prefix}-bolt`;
  const a = await createJob(f, "a");
  const b = await createJob(f, "b");
  const requests: Request[] = [
    // The first instant of 5 January in New York.
    {
      key: "first",
      createdAt: "2026-01-05T05:00:00Z",
      job: a,
      itemId: f.partId,
      onBom: true,
      quantity: 2,
      status: "Resolved",
      deliveredQuantity: 2,
      resolvedAt: "2026-01-05T05:30:00Z"
    },
    {
      key: "job-b",
      createdAt: "2026-01-06T12:00:00Z",
      job: b,
      itemId: f.partId,
      onBom: true,
      quantity: 3
    },
    {
      key: "elsewhere",
      createdAt: "2026-01-06T09:00:00Z",
      job: a,
      itemId: f.partId,
      onBom: true,
      quantity: 1,
      locationId: f.otherLocationId,
      status: "Dismissed"
    },
    // The last second of 6 January in New York, already 7 January in UTC.
    {
      key: "off-bom",
      createdAt: "2026-01-07T04:59:59Z",
      job: a,
      itemId: boltId,
      quantity: 1
    },
    {
      key: "note",
      createdAt: "2026-01-06T15:00:00Z",
      job: a,
      note: "A longer strap"
    },
    // 4 January in New York, though 5 January in UTC.
    {
      key: "before",
      createdAt: "2026-01-05T04:59:59Z",
      job: a,
      itemId: f.partId,
      onBom: true,
      quantity: 9
    },
    {
      key: "after",
      createdAt: "2026-01-07T05:00:00Z",
      job: a,
      itemId: boltId,
      quantity: 9
    }
  ];
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: boltId,
        readableId: `${f.prefix}-BOLT`,
        name: "Bolt",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Buy",
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("materialRequest")
      .values(
        requests.map((r) => ({
          id: `${f.prefix}-mr-${r.key}`,
          companyId: f.companyId,
          locationId: r.locationId ?? f.locationId,
          jobOperationId: r.job.operationId,
          itemId: r.itemId ?? null,
          jobMaterialId: r.onBom ? r.job.materialId : null,
          quantity: r.quantity ?? null,
          note: r.note ?? null,
          status: r.status ?? "Open",
          deliveredQuantity: r.deliveredQuantity ?? null,
          resolvedAt: r.resolvedAt ?? null,
          resolvedBy: r.resolvedAt ? USER : null,
          dismissedReason: r.status === "Dismissed" ? "Asked twice" : null,
          createdBy: USER,
          createdAt: r.createdAt
        }))
      )
      .execute();
  });
  return { boltId };
}

/** The summary's counts, with each instant as epoch milliseconds: PostgREST
 *  writes a timestamp in its own offset form. */
function rowsOf(result: Awaited<ReturnType<typeof getMaterialRequestSummary>>) {
  expect(result).toBeOk();
  return unwrap(result).rows.map((row) => ({
    jobItemId: row.jobItemId,
    itemId: row.itemId,
    requestCount: row.requestCount,
    quantityRequested: row.quantityRequested,
    quantityDelivered: row.quantityDelivered,
    jobCount: row.jobCount,
    offBomCount: row.offBomCount,
    lastRequestedAt: Date.parse(row.lastRequestedAt)
  }));
}

describe("the material request summary", () => {
  test("counts the requests of the range's days in the company's time zone, by part built and item asked for", async ({
    as,
    company
  }) => {
    const { boltId } = await raiseRequests(company);

    const rows = rowsOf(
      await getMaterialRequestSummary(as.employee(VIEW), RANGE)
    );

    expect(rows).toEqual([
      {
        jobItemId: company.assemblyId,
        itemId: company.partId,
        requestCount: 3,
        quantityRequested: 6,
        quantityDelivered: 2,
        jobCount: 2,
        offBomCount: 0,
        lastRequestedAt: Date.parse("2026-01-06T12:00:00Z")
      },
      {
        jobItemId: company.assemblyId,
        itemId: boltId,
        requestCount: 1,
        quantityRequested: 1,
        quantityDelivered: null,
        jobCount: 1,
        offBomCount: 1,
        lastRequestedAt: Date.parse("2026-01-07T04:59:59Z")
      },
      // A note-only request names no item, so it is not counted off the BOM.
      {
        jobItemId: company.assemblyId,
        itemId: null,
        requestCount: 1,
        quantityRequested: null,
        quantityDelivered: null,
        jobCount: 1,
        offBomCount: 0,
        lastRequestedAt: Date.parse("2026-01-06T15:00:00Z")
      }
    ]);
  });

  test("a location and statuses count only the requests that match both", async ({
    as,
    company
  }) => {
    await raiseRequests(company);

    const rows = rowsOf(
      await getMaterialRequestSummary(as.employee(VIEW), {
        ...RANGE,
        locationId: company.locationId,
        statuses: ["Open", "Resolved"]
      })
    );

    // The dismissed request at the other location drops out of the part's row.
    expect(rows[0]).toEqual({
      jobItemId: company.assemblyId,
      itemId: company.partId,
      requestCount: 2,
      quantityRequested: 5,
      quantityDelivered: 2,
      jobCount: 2,
      offBomCount: 0,
      lastRequestedAt: Date.parse("2026-01-06T12:00:00Z")
    });
    expect(rows.map((row) => row.requestCount)).toEqual([2, 1, 1]);
  });

  test("another company's requests are not counted", async ({
    as,
    otherCompany
  }) => {
    await raiseRequests(otherCompany);

    const rows = rowsOf(
      await getMaterialRequestSummary(as.employee(VIEW), RANGE)
    );

    expect(rows).toEqual([]);
  });

  test("a range that ends before it starts is refused", async ({ as }) => {
    const result = await getMaterialRequestSummary(as.employee(VIEW), {
      from: "2026-01-06",
      to: "2026-01-05"
    });

    expect(result).toBeRefused({ category: "validation" });
  });
});

describe("the material request list", () => {
  test("only a requested item the job does not list is off the BOM, and only a resolved request has a time to resolve", async ({
    as,
    company
  }) => {
    await raiseRequests(company);

    const result = await getMaterialRequests(as.employee(VIEW), {
      limit: 100,
      offset: 0,
      search: null
    });
    expect(result).toBeOk();
    const byKey = Object.fromEntries(
      unwrap(result).rows.map((row) => [
        row.id.slice(`${company.prefix}-mr-`.length),
        { onBom: row.onBom, minutesToResolve: row.minutesToResolve }
      ])
    );

    expect(byKey).toEqual({
      first: { onBom: true, minutesToResolve: 30 },
      "job-b": { onBom: true, minutesToResolve: null },
      elsewhere: { onBom: true, minutesToResolve: null },
      "off-bom": { onBom: false, minutesToResolve: null },
      note: { onBom: null, minutesToResolve: null },
      before: { onBom: true, minutesToResolve: null },
      after: { onBom: false, minutesToResolve: null }
    });
  });
});
