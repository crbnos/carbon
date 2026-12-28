// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An outside processing step keeps its supplier, its price per piece and its
// minimum from the quote to the item's routing, and from the routing to the
// job, or release asks for a supplier again and the purchase order line is $0.

import {
  type Actor,
  createServiceContext
} from "@carbon/api/service-fn.server";
import {
  type Company,
  createCompany,
  createJob,
  seed,
  USER
} from "@tests/helpers/company";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  getMethod,
  type JobCorrectionDefinition
} from "~/modules/production/production.service";

const client = getTestServiceRoleClient();
const SYSTEM: Actor = { type: "system", onBehalfOf: USER };

const ALL_PARTS = {
  billOfMaterial: true,
  billOfProcess: true,
  parameters: true,
  tools: true,
  steps: true,
  workInstructions: true
};

// The supplier's own minimum differs from the step's, so a test sees which
// one the copy took.
const SUPPLIER_MINIMUM = 40;
const STEP = { operationUnitCost: 2.5, operationMinimumCost: 75 };

let f: Company;
let processId: string;
let supplierProcessId: string;
let methodId: string;
const quoteId = () => `${f.prefix}-quote`;
const quoteLineId = () => `${f.prefix}-quote-line`;

test.beforeEach(async ({ db }) => {
  f = await createCompany(db);
  processId = `${f.prefix}-paint`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Powder coat",
        defaultStandardFactor: "Hours/Piece",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    supplierProcessId = (
      await trx
        .insertInto("supplierProcess")
        .values({
          supplierId: f.supplierId,
          processId,
          minimumCost: SUPPLIER_MINIMUM,
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    methodId = (
      await trx
        .updateTable("makeMethod")
        .set({ status: "Active" })
        .where("itemId", "=", f.assemblyId)
        .where("companyId", "=", f.companyId)
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  });
});

const context = () =>
  createServiceContext({
    actor: SYSTEM,
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => client,
    pg: () => f.db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });

/** A quote line for the assembly whose method is one outside step. */
async function quoteWithOutsideStep() {
  const child = { companyId: f.companyId, createdBy: USER };
  await seed(f, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        ...child,
        id: quoteId(),
        quoteId: `${f.prefix}-Q`,
        customerId: f.customerId,
        status: "Draft",
        currencyCode: "USD",
        exchangeRate: 1
      })
      .execute();
    await trx
      .insertInto("quotePayment")
      .values({ id: quoteId(), companyId: f.companyId })
      .execute();
    await trx
      .insertInto("quoteShipment")
      .values({ id: quoteId(), companyId: f.companyId })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        ...child,
        id: quoteLineId(),
        quoteId: quoteId(),
        itemId: f.assemblyId,
        description: "Assembly",
        methodType: "Make to Order",
        unitOfMeasureCode: "EA",
        quantity: [10]
      })
      .execute();
  });
  // The quote line insert creates its top-level make method.
  const quoteMakeMethod = await f.db
    .selectFrom("quoteMakeMethod")
    .select("id")
    .where("quoteLineId", "=", quoteLineId())
    .where("companyId", "=", f.companyId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("quoteOperation")
    .values({
      ...child,
      ...STEP,
      quoteId: quoteId(),
      quoteLineId: quoteLineId(),
      quoteMakeMethodId: quoteMakeMethod.id,
      processId,
      description: "Powder coat RAL 3020",
      operationType: "Outside Processing",
      operationSupplierProcessId: supplierProcessId
    })
    .execute();
  return quoteMakeMethod.id;
}

/** The item's routing as one outside step at `minimum`. */
async function routingWithOutsideStep(minimum: number) {
  await f.db
    .insertInto("methodOperation")
    .values({
      companyId: f.companyId,
      createdBy: USER,
      makeMethodId: methodId,
      processId,
      description: "Powder coat RAL 3020",
      operationType: "Outside Processing",
      operationSupplierProcessId: supplierProcessId,
      operationUnitCost: STEP.operationUnitCost,
      operationMinimumCost: minimum
    })
    .execute();
}

const outsideStepOf = (table: "methodOperation" | "jobOperation") =>
  f.db
    .selectFrom(table)
    .select((eb) => [
      "operationSupplierProcessId",
      eb.cast<number>("operationUnitCost", "float8").as("operationUnitCost"),
      eb
        .cast<number>("operationMinimumCost", "float8")
        .as("operationMinimumCost")
    ])
    .where("companyId", "=", f.companyId)
    .where("processId", "=", processId)
    .execute();

test.for(["quoteLineToItem", "quoteMakeMethodToItem"] as const)(
  "Save Method by %s keeps the outside step's supplier, price and minimum",
  async (type) => {
    const quoteMakeMethodId = await quoteWithOutsideStep();

    await getMethod(context(), {
      type,
      sourceId:
        type === "quoteLineToItem"
          ? `${quoteId()}:${quoteLineId()}`
          : quoteMakeMethodId,
      targetId: methodId,
      parts: ALL_PARTS
    });

    expect(await outsideStepOf("methodOperation")).toEqual([
      { operationSupplierProcessId: supplierProcessId, ...STEP }
    ]);
  }
);

test.for(["itemToJob", "itemToJobMakeMethod"] as const)(
  "a job's method by %s takes the outside step's supplier, price and minimum from the routing",
  async (type) => {
    await routingWithOutsideStep(STEP.operationMinimumCost);
    const { jobId } = await createJob(f, type);

    await getMethod(context(), {
      type,
      sourceId: f.assemblyId,
      targetId: await targetOf(type, jobId),
      parts: ALL_PARTS
    });

    expect(await outsideStepOf("jobOperation")).toEqual([
      { operationSupplierProcessId: supplierProcessId, ...STEP }
    ]);
  }
);

test.for(["itemToJob", "itemToJobMakeMethod"] as const)(
  "a job's method by %s takes the supplier's minimum when the routing has none",
  async (type) => {
    await routingWithOutsideStep(0);
    const { jobId } = await createJob(f, type);

    await getMethod(context(), {
      type,
      sourceId: f.assemblyId,
      targetId: await targetOf(type, jobId),
      parts: ALL_PARTS
    });

    expect(await outsideStepOf("jobOperation")).toEqual([
      {
        operationSupplierProcessId: supplierProcessId,
        operationUnitCost: STEP.operationUnitCost,
        operationMinimumCost: SUPPLIER_MINIMUM
      }
    ]);
  }
);

test.for(["itemToJob", "itemToJobMakeMethod"] as const)(
  "a job's method by %s keeps a correction's outside step's supplier, price and minimum for when it triggers",
  async (type) => {
    await seed(f, async (trx) => {
      const correction = await trx
        .insertInto("methodCorrection")
        .values({
          makeMethodId: methodId,
          name: "Coating chipped",
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("methodOperation")
        .values({
          ...STEP,
          makeMethodId: methodId,
          methodCorrectionId: correction.id,
          processId,
          description: "Recoat RAL 3020",
          operationType: "Outside Processing",
          operationSupplierProcessId: supplierProcessId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    const { jobId } = await createJob(f, type);

    await getMethod(context(), {
      type,
      sourceId: f.assemblyId,
      targetId: await targetOf(type, jobId),
      parts: ALL_PARTS
    });

    // Triggering the correction inserts these operations onto the job as
    // they are (triggerCorrection).
    const { definition } = await f.db
      .selectFrom("jobCorrection")
      .select("definition")
      .where("jobId", "=", jobId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const operations = (definition as JobCorrectionDefinition).operations;
    expect(
      operations.map(({ operation }) => ({
        operationSupplierProcessId: operation.operationSupplierProcessId,
        operationUnitCost: operation.operationUnitCost,
        operationMinimumCost: operation.operationMinimumCost
      }))
    ).toEqual([{ operationSupplierProcessId: supplierProcessId, ...STEP }]);
  }
);

/** itemToJob writes into the job; itemToJobMakeMethod into its make method. */
async function targetOf(
  type: "itemToJob" | "itemToJobMakeMethod",
  jobId: string
) {
  if (type === "itemToJob") return jobId;
  return (
    await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", jobId)
      .where("companyId", "=", f.companyId)
      .where("parentMaterialId", "is", null)
      .executeTakeFirstOrThrow()
  ).id;
}
