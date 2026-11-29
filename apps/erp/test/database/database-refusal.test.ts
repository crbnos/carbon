// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Postgres leaves the key out of a refusal's detail under row-level security.
// The columns then come from the constraint it named, in the real catalog.
import { refusalDetail, defineServiceFn } from "@carbon/api/service-fn.server";
import {
  databaseRefusal,
  withConstraintColumns
} from "@packages/api/src/database-refusal";
import { expect } from "vitest";
import { z } from "zod";
import { USER } from "./fixtures/always-post";
import { keyCaller, twoCompanyTest } from "./two-companies";

twoCompanyTest(
  "a write refused under row-level security names the field, the record and the value sent",
  async (t) => {
    const asKey = await keyCaller(t.ours, { "parts.parts": "Full" });
    const create = defineServiceFn({
      input: z.object({ id: z.string(), unitOfMeasureCode: z.string() }),
      permission: {},
      async run(ctx, { id, unitOfMeasureCode }) {
        const { error } = await asKey.from("item").insert({
          readableId: id,
          name: id,
          type: "Part",
          itemTrackingType: "Inventory",
          unitOfMeasureCode,
          companyId: t.ours.companyId,
          createdBy: USER
        });
        // The premise: no column in what Postgres said.
        expect(error?.details).not.toContain("unitOfMeasureCode");
        return error
          ? ctx.error("internal", "Failed to insert part", error)
          : { id };
      }
    });

    const { error } = await create(t.as.system(), {
      id: "PART-1",
      unitOfMeasureCode: "NOPE"
    });

    expect(error).toMatchObject({
      category: "conflict",
      message:
        'Failed to insert part "PART-1": "unitOfMeasureCode" does not match an existing "unitOfMeasure" (value "NOPE").'
    });
    expect(refusalDetail(error!)).toMatchObject({
      title: "Failed to insert part",
      field: "unitOfMeasureCode",
      fields: ["unitOfMeasureCode"],
      value: "NOPE",
      record: "PART-1"
    });
  }
);

twoCompanyTest(
  "a duplicate's columns are the constraint's, in its order, without the company",
  async (t) => {
    const refusal = databaseRefusal({
      code: "23505",
      message: 'duplicate key value violates unique constraint "item_unique"',
      details: null
    })!;
    const named = await withConstraintColumns(refusal, () => t.ours.db);
    expect(named.reason.values.columns).toBe(
      '"readableId", "revision", "type"'
    );
  }
);

twoCompanyTest(
  "a constraint name that two tables share is looked up by its table",
  async (t) => {
    const shared = (table: string) =>
      databaseRefusal({
        code: "23503",
        message: `insert or update on table "${table}" violates foreign key constraint "quoteOperation_operationSupplierProcessId_fkey"`,
        details: 'Key is not present in table "supplierProcess".'
      })!;
    for (const table of ["quoteOperation", "methodOperation"]) {
      const named = await withConstraintColumns(
        shared(table),
        () => t.ours.db
      );
      expect(named.reason.values.columns).toBe(
        '"operationSupplierProcessId"'
      );
    }
    // Without the table it could be either one's.
    const ambiguous = shared("quoteOperation");
    const { table: _, ...values } = ambiguous.reason.values;
    const unnamed = { ...ambiguous, reason: { ...ambiguous.reason, values } };
    expect(
      await withConstraintColumns(unnamed as never, () => t.ours.db)
    ).toBe(unnamed);
  }
);
