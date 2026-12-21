// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An inspector saves one cell of the shop floor's inspection grid.

import { action } from "@mes/routes/x+/inspection-lot.$id.measurement";
import { type Company, seedBatch } from "@tests/helpers/company";
import { inspectionLot, readLot } from "@tests/helpers/inspection-lot";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";

/** Saves the cell to the lot's address as someone with the given level on
 *  Inspections, and gives back who saved it and what the grid gets. */
async function save(
  company: Company,
  lotId: string,
  cell: Record<string, string>,
  level: "View" | "Edit" = "Edit"
) {
  const { headers, userId } = await employeeSession(company, [
    { module: "Quality", page: "quality.inspections", level }
  ]);
  const body = new FormData();
  for (const [key, value] of Object.entries(cell)) body.set(key, value);
  const url = `http://mes.test/x/inspection-lot/${lotId}/measurement`;
  const response = await action({
    request: new Request(url, { method: "POST", headers, body }),
    params: { id: lotId },
    context: {}
  } as unknown as Parameters<typeof action>[0]).catch(
    (thrown: unknown) => thrown
  );
  return { userId, response };
}

const UNTOUCHED = { status: "Pending", samples: [] };

test("a reading is saved on the lot, by whoever took it", async ({
  company
}) => {
  const { lotId, boreId } = await inspectionLot(company);

  const { userId, response } = await save(company, lotId, {
    inspectionId: lotId,
    inspectionFeatureId: boreId,
    position: "2",
    value: "9.94"
  });

  expect(response).toMatchObject({
    data: {
      data: { measurementStatus: "Failed", sampleStatus: "Failed" },
      error: null
    }
  });
  expect(await readLot(company, lotId)).toEqual({
    status: "In Progress",
    samples: [
      {
        position: 2,
        status: "Failed",
        inspectedBy: userId,
        readings: [
          {
            feature: boreId,
            value: 9.94,
            status: "Failed",
            inspectedBy: userId
          }
        ]
      }
    ]
  });
});

test("a reading named for another lot than the page's is saved on neither", async ({
  company
}) => {
  const lot = await inspectionLot(company, "1");
  const other = await inspectionLot(company, "2");

  const { response } = await save(company, lot.lotId, {
    inspectionId: other.lotId,
    inspectionFeatureId: other.boreId,
    position: "0",
    value: "10"
  });

  expect(response).toMatchObject({
    data: { error: { message: expect.any(String) } }
  });
  expect(await readLot(company, lot.lotId)).toEqual(UNTOUCHED);
  expect(await readLot(company, other.lotId)).toEqual(UNTOUCHED);
});

test("a reading on a closed lot is refused", async ({ company }) => {
  const { lotId, boreId } = await inspectionLot(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("inspection")
      .set({ status: "Passed" })
      .where("id", "=", lotId)
      .execute()
  );

  const { response } = await save(company, lotId, {
    inspectionId: lotId,
    inspectionFeatureId: boreId,
    position: "0",
    value: "10"
  });

  expect(response).toMatchObject({
    data: { error: { message: expect.any(String) } }
  });
  expect(await readLot(company, lotId)).toEqual({
    status: "Passed",
    samples: []
  });
});

test("someone who only views inspections saves no reading", async ({
  company
}) => {
  const { lotId, boreId } = await inspectionLot(company);

  const { response } = await save(
    company,
    lotId,
    {
      inspectionId: lotId,
      inspectionFeatureId: boreId,
      position: "0",
      value: "10"
    },
    "View"
  );

  expect(response).toBeInstanceOf(Response);
  expect(await readLot(company, lotId)).toEqual(UNTOUCHED);
});
