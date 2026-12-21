// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"ASSEMBLER_SERVICE_URL":"http://127.0.0.1:9"}

// Cancelling a model's optimisation marks a running one Failed at once, so
// the viewer settles. The assembler's job is cancelled best effort: nothing
// listens at the assembler URL above, and the cancel still stands.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { cancelModelOptimize } from "~/modules/documents/documents.server";

type OptimizeStatus = "Processing" | "Success";

/** A model whose optimisation is `status`. */
const addModel = (company: Company, optimizeStatus: OptimizeStatus) =>
  seedBatch(company, (trx) =>
    trx
      .insertInto("modelUpload")
      .values({
        modelPath: `${company.companyId}/models/${company.prefix}.step`,
        optimizeStatus,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  );

const optimizeOf = (company: Company, id: string) =>
  company.db
    .selectFrom("modelUpload")
    .select(["optimizeStatus", "optimizeError"])
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

test("marks a running optimisation Failed when the assembler cannot be reached", async ({
  as,
  company
}) => {
  const model = await addModel(company, "Processing");

  const result = await cancelModelOptimize(as.system(), {
    modelUploadId: model.id
  });

  expect(result).toBeOk({ cancelled: true });
  expect(await optimizeOf(company, model.id)).toEqual({
    optimizeStatus: "Failed",
    optimizeError: "Cancelled by user"
  });
});

test("leaves a finished optimisation as it is", async ({ as, company }) => {
  const model = await addModel(company, "Success");

  const result = await cancelModelOptimize(as.system(), {
    modelUploadId: model.id
  });

  expect(result).toBeOk({ cancelled: false });
  expect(await optimizeOf(company, model.id)).toEqual({
    optimizeStatus: "Success",
    optimizeError: null
  });
});
