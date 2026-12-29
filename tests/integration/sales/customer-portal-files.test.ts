// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// The customer portal is an open link: it serves the photos and PDFs operators
// recorded on that customer's jobs, and nothing else of the company. Storage is
// stubbed (CI runs none) and answers every download, so what is refused is
// refused by the route.

import {
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { callRoute } from "@tests/helpers/route";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";
import { loader } from "~/routes/share+/customer.$id.$";

beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input)
    );
    return pathname.startsWith("/storage/v1/object/")
      ? new Response("photo")
      : network(input, init);
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** A job for the customer with a File step, and `fileName` recorded on it. */
async function recordedFile(
  f: Company,
  key: string,
  customerId: string,
  fileName = "photo.png"
) {
  const { jobId, operationId } = await createJob(f, key);
  const path = `${f.companyId}/job/${operationId}/step/abc/${fileName}`;
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("job")
      .set({ customerId })
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute();
    const step = await trx
      .insertInto("jobOperationStep")
      .values({
        operationId,
        name: "Photo",
        type: "File",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobOperationStepRecord")
      .values({
        jobOperationStepId: step.id,
        index: 0,
        value: path,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { operationId, path };
}

/** The status the company's portal for its customer answers for a file. */
async function portalOf(f: Company) {
  const id = crypto.randomUUID();
  await f.db
    .insertInto("externalLink")
    .values({
      id,
      documentType: "Customer",
      documentId: f.customerId,
      customerId: f.customerId,
      companyId: f.companyId
    })
    .execute();
  return async (path: string) => {
    const response = await callRoute(
      loader,
      // An address of its own per request: the route limits each to ten a minute.
      new Request("http://erp.test/share/customer", {
        headers: { "x-forwarded-for": crypto.randomUUID() }
      }),
      { params: { id, "*": path } }
    );
    return response.status;
  };
}

test("the portal serves a photo recorded on its own customer's job", async ({
  company
}) => {
  const portal = await portalOf(company);
  const { path } = await recordedFile(company, "1", company.customerId);

  expect(await portal(path)).toBe(200);
});

test("the portal refuses a photo of another customer of the same company", async ({
  company
}) => {
  const portal = await portalOf(company);
  const otherCustomerId = `${company.prefix}-customer-2`;
  await company.db
    .insertInto("customer")
    .values({
      id: otherCustomerId,
      readableId: otherCustomerId,
      name: otherCustomerId,
      companyId: company.companyId
    })
    .execute();
  const { path } = await recordedFile(company, "2", otherCustomerId);

  expect(await portal(path)).toBe(403);
});

test("the portal refuses a photo of a job made for no customer", async ({
  company
}) => {
  const portal = await portalOf(company);
  const { operationId } = await createJob(company);
  const path = `${company.companyId}/job/${operationId}/step/abc/photo.png`;

  expect(await portal(path)).toBe(403);
});

test("the portal refuses a recorded CAD model of its own customer's job", async ({
  company
}) => {
  const portal = await portalOf(company);
  const { path } = await recordedFile(
    company,
    "1",
    company.customerId,
    "bracket.step"
  );

  expect(await portal(path)).toBe(404);
});

test("the portal refuses a file of its customer's job that no operator recorded", async ({
  company
}) => {
  const portal = await portalOf(company);
  const { operationId } = await recordedFile(company, "1", company.customerId);

  expect(
    await portal(
      `${company.companyId}/job/${operationId}/step/abc/internal.png`
    )
  ).toBe(404);
});

test("the portal refuses a photo of another company", async ({
  company,
  otherCompany
}) => {
  const portal = await portalOf(company);
  const { path } = await recordedFile(
    otherCompany,
    "1",
    otherCompany.customerId
  );
  const own = `${company.companyId}/job/x/step/abc/photo.png`;

  expect(await portal(path)).toBe(404);
  // The same file, reached by climbing out of the company's own folder.
  expect(await portal(`${own}/../../../../../../${path}`)).toBe(404);
});
