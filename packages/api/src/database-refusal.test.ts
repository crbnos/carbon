// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  databaseRefusal,
  withCallerValues,
  withConstraintColumns
} from "@carbon/database/database-refusal";
import { InternalFailure } from "@carbon/database/refusal";
import {
  createServiceContext,
  defineServiceFn,
  toResult
} from "./service-fn.server";

// Shapes copied from what PostgREST and node-postgres return.
const duplicateId = {
  code: "23505",
  message: 'duplicate key value violates unique constraint "jobOperation_pkey"',
  details: 'Key (id, "companyId")=(abc, c1) already exists.'
};
const missingProcedure = {
  code: "23503",
  message:
    'insert or update on table "jobOperation" violates foreign key constraint "jobOperation_procedureId_fkey"',
  details: 'Key ("procedureId")=(p1) is not present in table "procedure".'
};

// Under row-level security Postgres leaves the key out of the detail.
const hiddenDuplicate = {
  code: "23505",
  message: 'duplicate key value violates unique constraint "item_unique"',
  details: null
};

// Answers the one catalog query `withConstraintColumns` makes.
describe("databaseRefusal", () => {
  it("passes a trigger's own text through under its constraint code's category", () => {
    const message =
      'Cannot delete unit of measure "KG" because it is in use: jobMaterial (2)';
    expect(databaseRefusal({ code: "23503", message, details: null })).toEqual({
      category: "conflict",
      message,
      reason: { code: "raw", values: { text: message } }
    });
  });
});

describe("a service function's database refusal", () => {
  const ctx = createServiceContext({
    actor: { type: "system", onBehalfOf: "user-1" },
    company: { id: "c1", groupId: "g1" },
    caller: {} as never,
    system: () => ({}) as never,
    pg: () => ({}) as never,
    kv: () => ({}) as never
  });

  it("is reported as the refusal when the driver throws it", async () => {
    const create = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run() {
        throw Object.assign(new Error("fk"), missingProcedure);
      }
    });
    const { error } = toResult(await create(ctx, {}));
    expect(error).toMatchObject({ category: "conflict", status: 409 });
  });

  it("keeps an internal message's own words and drops the cause's text after them", async () => {
    const missingTable = {
      code: "42P01",
      message: 'relation "secretTable" does not exist'
    };
    const apply = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        return new InternalFailure({
          message: `Failed to apply planning actions: ${missingTable.message}`,
          cause: missingTable
        });
      }
    });
    const { error } = toResult(await apply(ctx, {}));
    expect(error).toMatchObject({
      category: "internal",
      message: "Failed to apply planning actions"
    });
  });

  it("names a refusal without Postgres' sentence when the message is the cause's text", async () => {
    const create = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        return new InternalFailure({
          message: duplicateId.message,
          cause: duplicateId
        });
      }
    });
    const { error } = toResult(await create(ctx, {}));
    expect(error?.category).toBe("conflict");
    expect(error?.message).not.toContain("duplicate key value");
  });
});

describe("a refusal Postgres withheld the key from", () => {
  it("stays as it was when the lookup fails", async () => {
    const refusal = databaseRefusal(hiddenDuplicate)!;
    await expect(
      withConstraintColumns(refusal, () => ({}) as never)
    ).resolves.toBe(refusal);
  });

  it("adds the record and the value the caller sent", () => {
    const refusal = withCallerValues(databaseRefusal(missingProcedure)!, {
      id: "OP-1",
      procedureId: "p-404"
    });
    expect(refusal.reason.values).toMatchObject({
      record: "OP-1",
      value: "p-404"
    });
  });
});
