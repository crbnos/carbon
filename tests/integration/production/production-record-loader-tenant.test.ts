// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job's Production Record reads only its own company's rows: custom fields
// that name another company's user or supplier show the id as stored, and rows
// of another company that carry the job's id never reach the record.

import { loadProductionRecord } from "@carbon/database/production-record-reads";
import {
  type Company,
  createCompany,
  createJob,
  seed,
  USER
} from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { recordOf, seedConsumption } from "@tests/helpers/production-record";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

describe("production record loader", () => {
  let f: Company;
  let other: Company;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    other = await createCompany(db);
  });

  test("a job's custom fields name the user, customer and supplier of the company and show another company's id as stored", async () => {
    const job = await createJob(f, "fields");
    const userId = `${f.prefix}-dana`;
    const outsiderId = `${other.prefix}-outsider`;
    await withoutTriggers(f.db, async (trx) => {
      await trx
        .insertInto("user")
        .values([
          {
            id: userId,
            email: `${userId}@example.com`,
            firstName: "Dana",
            lastName: "Lee"
          },
          {
            id: outsiderId,
            email: `${outsiderId}@example.com`,
            firstName: "Sam",
            lastName: "Roe"
          }
        ])
        .execute();
      for (const [company, id] of [
        [f, userId],
        [other, outsiderId]
      ] as const) {
        await trx
          .insertInto("employeeType")
          .values({ id, name: "Employee", companyId: company.companyId })
          .execute();
        await trx
          .insertInto("employee")
          .values({
            id,
            employeeTypeId: id,
            companyId: company.companyId,
            active: true
          })
          .execute();
      }
    });
    const field = (key: string) => `${f.prefix}-cf-${key}`;
    // attributeDataType ids: 5 Text, 6 User, 7 Customer, 8 Supplier.
    await seed(f, (trx) =>
      trx
        .insertInto("customField")
        .values(
          (
            [
              ["owner", "Owner", 1, 6, true],
              ["inspector", "Inspector", 2, 6, true],
              ["customer", "End customer", 0, 7, true],
              ["supplier", "Plater", 3, 8, true],
              ["notes", "Notes", 4, 5, true],
              ["retired", "Retired", 5, 5, false]
            ] as const
          ).map(([key, name, sortOrder, dataTypeId, active]) => ({
            id: field(key),
            name,
            sortOrder,
            dataTypeId,
            active,
            table: "job",
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute()
    );
    await seed(f, (trx) =>
      trx
        .updateTable("job")
        .set({
          customFields: {
            [field("owner")]: userId,
            [field("inspector")]: outsiderId,
            [field("customer")]: f.customerId,
            [field("supplier")]: other.supplierId,
            [field("notes")]: "",
            [field("retired")]: "kept out: its definition is inactive"
          }
        })
        .where("id", "=", job.jobId)
        .where("companyId", "=", f.companyId)
        .execute()
    );

    const record = await recordOf(f, job.jobId);
    expect(record.job.customFields).toEqual([
      { name: "End customer", value: `${f.prefix} customer` },
      { name: "Owner", value: "Dana Lee" },
      { name: "Inspector", value: outsiderId },
      { name: "Plater", value: other.supplierId }
    ]);
  });

  // Every read is scoped by company: rows of another company that carry this
  // job's id (a bad import, a copied attribute) never reach its record.
  test("another company's rows that name a job's id stay out of the job's record", async () => {
    const job = await createJob(f, "tenant");
    await seedConsumption(f, job.jobId, f.partId, -2, job.operationId);

    const leak = (key: string) => `${other.prefix}-leak-${key}`;
    await withoutTriggers(other.db, async (trx) => {
      const owned = { companyId: other.companyId, createdBy: USER };
      await trx
        .insertInto("jobMakeMethod")
        .values({
          id: leak("method"),
          jobId: job.jobId,
          itemId: other.assemblyId,
          ...owned
        })
        .execute();
      await trx
        .insertInto("jobOperation")
        .values({
          id: leak("operation"),
          jobId: job.jobId,
          jobMakeMethodId: leak("method"),
          processId: leak("process"),
          description: "Leaked step",
          ...owned
        })
        .execute();
      await trx
        .insertInto("jobMaterial")
        .values({
          id: leak("material"),
          jobId: job.jobId,
          jobMakeMethodId: leak("method"),
          jobOperationId: leak("operation"),
          itemId: other.serviceId,
          itemType: "Part",
          methodType: "Pull from Inventory",
          description: "Leaked line",
          quantity: 7,
          estimatedQuantity: 7,
          quantityIssued: 7,
          ...owned
        })
        .execute();
      await trx
        .insertInto("trackedEntity")
        .values({
          id: leak("lot"),
          readableId: "LEAKED-LOT",
          quantity: 5,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: other.partId,
          itemId: other.partId,
          ...owned
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values([
          {
            entryType: "Consumption",
            documentType: "Job Consumption",
            documentId: job.jobId,
            documentLineId: job.operationId,
            itemId: other.partId,
            locationId: other.locationId,
            quantity: -9,
            ...owned
          },
          {
            entryType: "Output",
            documentType: "Job Receipt",
            documentId: job.jobId,
            itemId: other.partId,
            trackedEntityId: leak("lot"),
            locationId: other.locationId,
            quantity: 5,
            ...owned
          }
        ])
        .execute();
      for (const [type, attributes] of [
        ["Consume", { Job: job.jobId, "Job Material": leak("material") }],
        ["Scrap", { Job: job.jobId, "Job Make Method": leak("method") }]
      ] as const) {
        const id = leak(type);
        await trx
          .insertInto("trackedActivity")
          .values({ id, type, attributes, ...owned })
          .execute();
        await trx
          .insertInto("trackedActivityInput")
          .values({
            trackedActivityId: id,
            trackedEntityId: leak("lot"),
            quantity: 1,
            ...owned
          })
          .execute();
      }
      await trx
        .insertInto("productionQuantity")
        .values({
          jobOperationId: leak("operation"),
          type: "Scrap",
          quantity: 1,
          ...owned
        })
        .execute();
    });

    const record = await recordOf(f, job.jobId);
    expect({
      materials: record.materials,
      steps: record.steps,
      scrap: record.scrap,
      lots: record.output.lots,
      purchases: record.purchases
    }).toEqual({
      materials: [
        {
          step: "1. Assemble",
          item: `${f.prefix}-PART`,
          description: "Bracket",
          batch: null,
          // The fixture's part has no unit of measure.
          unit: null,
          quantity: 2
        }
      ],
      steps: [
        {
          step: "1. Assemble",
          firstDate: null,
          people: [],
          equipment: [],
          materials: [`${f.prefix}-PART`]
        }
      ],
      scrap: [],
      lots: [],
      purchases: []
    });
    // The job is not the other company's.
    expect(
      await loadProductionRecord(other.db, other.companyId, job.jobId, {
        timeZone: "UTC"
      })
    ).toBeNull();
  });
});
