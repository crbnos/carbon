// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  workflowDefinitionSchema,
  SUCCESS_HANDLE,
  DEFAULT_HANDLE
} from "@carbon/ee/workflows";
import { sql } from "kysely";
import { type Company, USER, seedBatch } from "./company";

export async function seedRefill(
  f: Company,
  s: {
    itemId: string;
    jobId: string;
    line: { id: string };
    quantityIssued: () => Promise<number>;
  },
  shelfId: string,
  remaining: number,
  soon: string,
  later: string,
  reissuedTo?: string
) {
  const { companyId, locationId } = f;
  const itemId = s.itemId;
  const oldId = itemId + "-old",
    newId = itemId + "-new",
    fieldId = itemId + "-rate";
  const first = "2026-01-01T09:00:00Z",
    drawn = "2026-01-02T09:00:00Z",
    next = "2026-01-03T09:00:00Z";
  const loads = [
    { id: oldId, quantity: 10, createdAt: first },
    { id: newId, quantity: 12, createdAt: next }
  ];
  const common = { companyId, createdBy: USER };
  const rateField = "Daily usage " + itemId;
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("jobMaterial")
      .set({
        storageUnitId: shelfId,
        quantity: 10,
        estimatedQuantity: 10,
        quantityIssued: reissuedTo ? 0 : 10 - remaining
      })
      .where("companyId", "=", companyId)
      .where("id", "=", s.line.id)
      .execute();
    await trx
      .insertInto("customField")
      .values({
        ...common,
        id: fieldId,
        name: rateField,
        table: "job",
        dataTypeId: 4,
        active: true
      })
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values(
        loads.map(({ id, quantity }) => ({
          ...common,
          id,
          readableId: id === oldId ? "OLD" : "NEW",
          quantity: id === oldId ? remaining : quantity,
          status: "Available" as const,
          sourceDocument: "Item" as const,
          sourceDocumentId: itemId,
          itemId,
          expirationDate: id === oldId ? later : soon
        }))
      )
      .execute();
    await trx
      .insertInto("stockTransfer")
      .values(
        loads.map(({ id, createdAt }) => ({
          ...common,
          locationId,
          id: "st-" + id,
          stockTransferId: "ST-" + id,
          status: "Completed" as const,
          createdAt,
          completedAt: createdAt
        }))
      )
      .execute();
    await trx
      .insertInto("stockTransferLine")
      .values(
        loads.map(({ id, quantity }) => ({
          ...common,
          stockTransferId: "st-" + id,
          itemId,
          trackedEntityId: id,
          requiresBatchTracking: true,
          quantity,
          pickedQuantity: quantity,
          toStorageUnitId: shelfId
        }))
      )
      .execute();
    await trx
      .insertInto("trackedActivity")
      .values({
        ...common,
        id: "draw-" + oldId,
        createdAt: drawn,
        type: "Consume",
        sourceDocument: "Job Material",
        sourceDocumentId: s.line.id,
        attributes: { Job: s.jobId }
      })
      .execute();
    await trx
      .insertInto("trackedActivityInput")
      .values({
        ...common,
        trackedActivityId: "draw-" + oldId,
        createdAt: drawn,
        trackedEntityId: oldId,
        quantity: 10 - remaining
      })
      .execute();
    const arrivals = loads.map(({ id, quantity, createdAt }) => ({
      ...common,
      locationId,
      itemId,
      storageUnitId: shelfId,
      entryType: "Transfer" as const,
      documentType: "Direct Transfer" as const,
      documentId: "st-" + id,
      trackedEntityId: id,
      quantity,
      createdAt
    }));
    const movement = (documentId: string, quantity: number) => ({
      ...common,
      locationId,
      itemId,
      storageUnitId: shelfId,
      trackedEntityId: oldId,
      entryType: "Consumption" as const,
      documentType: "Job Consumption" as const,
      documentId,
      quantity,
      createdAt: drawn
    });
    await trx
      .insertInto("itemLedger")
      .values([
        arrivals[0]!,
        movement(s.jobId, remaining - 10),
        ...(reissuedTo
          ? [movement(s.jobId, 10), movement(reissuedTo, -10)]
          : []),
        arrivals[1]!
      ])
      .execute();
  });
  const read = async () => {
    const job = await f.db
      .selectFrom("job")
      .select(
        sql<number>`("customFields"->>${fieldId}::text)::float`.as("rate")
      )
      .where("companyId", "=", companyId)
      .where("id", "=", s.jobId)
      .executeTakeFirstOrThrow();
    const lots = await f.db
      .selectFrom("itemLedger")
      .select("trackedEntityId")
      .select((eb) => eb.fn.sum("quantity").as("balance"))
      .where("companyId", "=", companyId)
      .where("itemId", "=", itemId)
      .groupBy("trackedEntityId")
      .execute();
    const balance = (id: string) =>
      Number(lots.find((l) => l.trackedEntityId === id)?.balance);
    return {
      rate: job.rate,
      prior: balance(oldId),
      incoming: balance(newId),
      issued: await s.quantityIssued()
    };
  };
  return { itemId, oldId, newId, fieldId, rateField, read };
}

export type RefillFlow = "combined" | "separate" | "schedule";

export function refillSteps(
  f: Company,
  input: {
    jobId: string;
    itemId: string;
    stockTransferId: string;
    rateField: string;
  },
  ownerId: string,
  flow: RefillFlow
) {
  const scheduled = flow === "schedule";
  const position = { x: 0, y: 0 };
  const entity = (of: string, value: string) => ({
    kind: "literal",
    type: { kind: "entity", of },
    value
  });
  const literal = (of: string, value: unknown) => ({
    kind: "literal",
    type: { kind: "primitive", of },
    value
  });
  const material = {
    jobId: entity("job", input.jobId),
    stockTransferId: {
      kind: "ref",
      nodeId: "start",
      output: "record",
      path: []
    },
    itemId: entity("item", input.itemId)
  };
  const rateField = literal("string", input.rateField);
  const definition = workflowDefinitionSchema.parse({
    nodes: [
      {
        id: "start",
        name: "start",
        type: "trigger",
        position,
        data: scheduled
          ? {
              events: [],
              schedule: { freq: "Daily", hour: 7, minute: 0, tz: "UTC" }
            }
          : { events: ["stockTransfer.status.changed"] }
      },
      scheduled
        ? {
            id: "find",
            name: "find",
            type: "lookup",
            position,
            data: {
              entity: "job",
              returns: "one",
              match: [
                {
                  field: "id",
                  operator: "eq",
                  value: literal("string", input.jobId)
                }
              ]
            }
          }
        : {
            id: "refill",
            name: "refill",
            type: "action",
            position,
            data: {
              action: "job.consumePreviousBatch",
              inputs:
                flow === "separate" ? material : { ...material, rateField }
            }
          },
      flow === "separate"
        ? {
            id: "rate",
            name: "rate",
            type: "action",
            position,
            data: {
              action: "job.recalculateConsumptionRate",
              inputs: { ...material, rateField }
            }
          }
        : {
            id: "rate",
            name: "rate",
            type: "condition",
            position,
            data: {
              paths: [
                {
                  id: "measured",
                  kind: "if",
                  combinator: "and",
                  clauses: [
                    {
                      left: {
                        kind: "ref",
                        nodeId: scheduled ? "find" : "refill",
                        output: scheduled ? "result" : "record",
                        path: ["customFields." + input.rateField]
                      },
                      operator: "eq",
                      right: literal("number", 4)
                    }
                  ]
                },
                { id: "stale", kind: "else", combinator: "and", clauses: [] }
              ]
            }
          }
    ],
    edges: [
      {
        id: "first",
        source: "start",
        sourceHandle: DEFAULT_HANDLE,
        target: scheduled ? "find" : "refill",
        targetHandle: "in"
      },
      {
        id: "next",
        source: scheduled ? "find" : "refill",
        sourceHandle: SUCCESS_HANDLE,
        target: "rate",
        targetHandle: "in"
      }
    ]
  });
  const record = { id: input.stockTransferId, status: "Completed" };
  const dueAt = "2026-01-03T09:01:00Z";
  return {
    definition,
    payload: {
      runId: crypto.randomUUID(),
      companyId: f.companyId,
      workflowId: "wf",
      workflowVersionId: "v1",
      ownerId,
      eventId: scheduled ? "schedule" : "stockTransfer.status.changed",
      sourceEventId: "event",
      trigger: scheduled
        ? { kind: "schedule" as const, dueAt }
        : {
            kind: "record" as const,
            table: "stockTransfer",
            recordId: record.id,
            operation: "UPDATE" as const,
            record,
            before: { ...record, status: "Released" },
            after: record
          }
    }
  };
}
