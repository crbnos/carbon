// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { getDemandForecastReport } from "~/modules/production/production.service";
import { decodeCursor } from "~/utils/cursor";

test("forecast filters and cursor pages return dated rows in order", async ({
  company,
  db
}) => {
  const dates = Array.from({ length: 103 }, (_, index) =>
    new Date(Date.UTC(2026, 0, index)).toISOString().slice(0, 10)
  );
  const periodIds = dates.map(
    (_, index) => `${company.prefix}-period-${index}`
  );
  const projectionId = (index: number) =>
    `${company.prefix}-projection-${index}`;
  const cursorKeys = [
    "demandForecastReport:v1",
    company.companyId,
    company.locationId,
    company.partId,
    dates[1],
    dates[101]
  ];

  try {
    await db
      .insertInto("period")
      .values(
        dates.map((date, index) => ({
          id: periodIds[index],
          startDate: date,
          endDate: date,
          periodType: "Day" as const
        }))
      )
      .execute();
    // Insert in reverse date order so the first page detects missing SQL ordering.
    await db
      .insertInto("demandProjection")
      .values([
        ...Array.from({ length: 101 }, (_, index) => 101 - index).map(
          (index) => ({
            id: projectionId(index),
            itemId: company.partId,
            locationId: company.locationId,
            periodId: periodIds[index],
            forecastQuantity: 25,
            consumedQuantity: 8,
            companyId: company.companyId,
            createdBy: USER,
            updatedBy: USER
          })
        ),
        ...[
          {
            id: "before",
            itemId: company.partId,
            locationId: company.locationId,
            periodId: periodIds[0]
          },
          {
            id: "after",
            itemId: company.partId,
            locationId: company.locationId,
            periodId: periodIds[102]
          },
          {
            id: "other-item",
            itemId: company.assemblyId,
            locationId: company.locationId,
            periodId: periodIds[1]
          },
          {
            id: "other-location",
            itemId: company.partId,
            locationId: company.otherLocationId,
            periodId: periodIds[1]
          }
        ].map((row) => ({
          ...row,
          id: `${company.prefix}-${row.id}`,
          forecastQuantity: 99,
          consumedQuantity: 0,
          companyId: company.companyId,
          createdBy: USER,
          updatedBy: USER
        }))
      ])
      .execute();

    const item = await db
      .selectFrom("item")
      .select(["readableIdWithRevision", "name", "unitOfMeasureCode"])
      .where("id", "=", company.partId)
      .executeTakeFirstOrThrow();
    const params = {
      companyId: company.companyId,
      locationId: company.locationId,
      itemId: company.partId,
      startDate: dates[1],
      endDate: dates[101],
      cursorKeys
    };
    const first = await getDemandForecastReport(db, params);
    expect(first.results.map((row) => row.startDate)).toEqual(
      dates.slice(1, 101)
    );
    expect(first.results[0]).toEqual({
      itemId: company.partId,
      item: item.readableIdWithRevision,
      itemName: item.name,
      unitOfMeasureCode: item.unitOfMeasureCode,
      startDate: dates[1],
      endDate: dates[1],
      forecastQuantity: 25,
      consumedQuantity: 8,
      remainingQuantity: 17
    });
    const cursor = decodeCursor(first.nextCursor);
    expect(cursor).toEqual({
      values: [dates[100], company.partId],
      id: projectionId(100),
      keys: cursorKeys
    });

    const second = await getDemandForecastReport(db, {
      ...params,
      after: {
        startDate: dates[100],
        itemId: company.partId,
        id: projectionId(100)
      }
    });
    expect(second).toEqual({
      results: [
        {
          itemId: company.partId,
          item: item.readableIdWithRevision,
          itemName: item.name,
          unitOfMeasureCode: item.unitOfMeasureCode,
          startDate: dates[101],
          endDate: dates[101],
          forecastQuantity: 25,
          consumedQuantity: 8,
          remainingQuantity: 17
        }
      ],
      nextCursor: null
    });
  } finally {
    // Always: `period` has no company, so its rows are every test's.
    await db
      .deleteFrom("demandProjection")
      .where("companyId", "=", company.companyId)
      .execute();
    await db.deleteFrom("period").where("id", "in", periodIds).execute();
  }
});
