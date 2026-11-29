// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.
// The plan editor saves a plan's parameters as the whole list, with ids it
// minted: the save makes the rows exactly that list and never touches
// another plan's row.

import { replaceInspectionDocumentParameters } from "~/modules/quality/quality.service";
import { type Company, seed, USER } from "./fixtures/company";
import { expect, test } from "./test";

async function plan(company: Company, id: string) {
  await seed(company, (trx) =>
    trx
      .insertInto("inspectionDocument")
      .values({
        id,
        companyId: company.companyId,
        partId: company.partId,
        name: id,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

function save(
  company: Company,
  inspectionDocumentId: string,
  parameters: { id: string; key: string; value: string }[]
) {
  return replaceInspectionDocumentParameters(company.db, {
    inspectionDocumentId,
    companyId: company.companyId,
    userId: USER,
    parameters
  });
}

test("a save makes the parameters exactly the list sent, in its order", async ({
  company
}) => {
  const id = await plan(company, `${company.prefix}-plan`);
  await save(company, id, [
    { id: `${company.prefix}-p1`, key: "Ambient temp", value: "20 °C" },
    { id: `${company.prefix}-p2`, key: "Fixture", value: "F-12" },
    { id: `${company.prefix}-p3`, key: "Humidity", value: "< 60%" }
  ]);

  // Fixture moves first and changes value; Humidity is removed.
  const saved = await save(company, id, [
    { id: `${company.prefix}-p2`, key: "Fixture", value: "F-14" },
    { id: `${company.prefix}-p1`, key: "Ambient temp", value: "20 °C" }
  ]);

  expect(saved).toEqual([
    { id: `${company.prefix}-p2`, key: "Fixture", value: "F-14", sortOrder: 0 },
    {
      id: `${company.prefix}-p1`,
      key: "Ambient temp",
      value: "20 °C",
      sortOrder: 1
    }
  ]);
  expect(await save(company, id, [])).toEqual([]);
});

test("a save that names another plan's parameter changes neither plan", async ({
  company,
  db
}) => {
  const first = await plan(company, `${company.prefix}-plan-a`);
  const second = await plan(company, `${company.prefix}-plan-b`);
  await save(company, first, [
    { id: `${company.prefix}-a1`, key: "Fixture", value: "F-12" }
  ]);
  await save(company, second, [
    { id: `${company.prefix}-b1`, key: "Torque", value: "4 Nm" }
  ]);

  await expect(
    save(company, second, [
      { id: `${company.prefix}-a1`, key: "Fixture", value: "Overwritten" }
    ])
  ).rejects.toThrow();

  const rows = await db
    .selectFrom("inspectionDocumentParameter")
    .select(["inspectionDocumentId", "id", "value"])
    .where("companyId", "=", company.companyId)
    .orderBy("id")
    .execute();
  expect(rows).toEqual([
    { inspectionDocumentId: first, id: `${company.prefix}-a1`, value: "F-12" },
    { inspectionDocumentId: second, id: `${company.prefix}-b1`, value: "4 Nm" }
  ]);
});
