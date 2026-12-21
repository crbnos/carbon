// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Attaching a released Onshape export to its item, through PostgREST as the
// service role. Storage is answered here: it keeps the objects it is sent, and
// a PostgREST request can be refused once.
import {
  attachOnshapeAssetsToItem,
  type OnshapeModelFile
} from "@packages/jobs/src/inngest/functions/integrations/onshape-attach";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";

const objects = new Set<string>();
const moves: string[] = [];
/** The next PostgREST request of this method to this table fails. */
let refusal: { method: string; table: string } | null = null;

beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input)
    );
    const method = init?.method ?? "GET";
    if (
      refusal &&
      refusal.method === method &&
      pathname === `/rest/v1/${refusal.table}`
    ) {
      refusal = null;
      return Response.json({ message: "unavailable" }, { status: 500 });
    }
    const prefix = "/storage/v1/object/";
    if (!pathname.startsWith(prefix)) return network(input, init);
    const path = decodeURIComponent(pathname.slice(prefix.length));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const notFound = () =>
      Response.json(
        { statusCode: "404", error: "not_found", message: "Object not found" },
        { status: 400 }
      );
    if (path === "move") {
      const from = `${body.bucketId}/${body.sourceKey}`;
      const to = `${body.destinationBucket ?? body.bucketId}/${body.destinationKey}`;
      if (!objects.has(from) || objects.has(to)) return notFound();
      objects.delete(from);
      objects.add(to);
      moves.push(to);
      return Response.json({ message: "Successfully moved" });
    }
    if (path.startsWith("info/")) {
      return objects.has(path.slice("info/".length))
        ? Response.json({ name: path })
        : notFound();
    }
    if (method === "DELETE") {
      for (const key of body.prefixes as string[])
        objects.delete(`${path}/${key}`);
      return Response.json([]);
    }
    return notFound();
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** The company's part, on an earlier Onshape generation of its model. */
async function onEarlierGeneration(company: Company) {
  const prior = `onshape-${company.prefix}-legacy`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("modelUpload")
      .values({
        id: prior,
        name: "SADDLE.A.gltf",
        modelPath: `${company.companyId}/models/${prior}.gltf.zst`,
        size: 12880000,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("item")
      .set({ modelUploadId: prior })
      .where("id", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return prior;
}

/** A released export, staged as the assembler's fetch leaves it. */
function staged(company: Company): Required<OnshapeModelFile> {
  const model = {
    fileName: "SADDLE.A.step",
    stagedPath: `${company.companyId}/models/onshape-fetch-${company.prefix}.step`,
    size: 22,
    contentHash: "content-1",
    sourceId: `onshape-${company.prefix}-v2`
  };
  objects.add(`temp-staging/${model.stagedPath}`);
  return model;
}

const attach = (
  client: Parameters<typeof attachOnshapeAssetsToItem>[0],
  company: Company,
  model: OnshapeModelFile,
  itemId = company.partId
) =>
  attachOnshapeAssetsToItem(client, {
    companyId: company.companyId,
    createdBy: USER,
    itemId,
    sourceDocument: "Part",
    model
  });

const itemOf = (company: Company, itemId = company.partId) =>
  company.db
    .selectFrom("item")
    .select(["name", "modelUploadId"])
    .where("id", "=", itemId)
    .executeTakeFirstOrThrow();

const modelsOf = (company: Company) =>
  company.db
    .selectFrom("modelUpload")
    .select(["id", "name", "modelPath", "size", "originalSize"])
    .where("companyId", "=", company.companyId)
    .orderBy("id")
    .execute();

const documentsOf = (company: Company) =>
  company.db
    .selectFrom("document")
    .select("name")
    .where("companyId", "=", company.companyId)
    .execute();

test("a release replaces an earlier Onshape generation, keeping that model and the item's data", async ({
  client,
  company
}) => {
  const prior = await onEarlierGeneration(company);
  const before = await modelsOf(company);
  const model = staged(company);

  expect(await attach(client, company, model)).toEqual({
    modelUploadId: model.sourceId,
    documentIds: [],
    preservedPriorModelAsDocument: false
  });
  expect(await itemOf(company)).toEqual({
    name: "Bracket",
    modelUploadId: model.sourceId
  });
  expect(await modelsOf(company)).toEqual([
    ...before,
    {
      id: model.sourceId,
      name: "SADDLE.A.step",
      modelPath: `${company.companyId}/models/${model.sourceId}.step`,
      // bigint columns come back as strings.
      size: "22",
      originalSize: "22"
    }
  ]);
  expect(before.map(({ id }) => id)).toEqual([prior]);
  expect(await documentsOf(company)).toEqual([]);
});

// A redelivery must link the model the failed run made, not make another.
test("a retry after the item link failed links the model the first run made", async ({
  client,
  company
}) => {
  await onEarlierGeneration(company);
  const model = staged(company);
  const moved = moves.length;

  refusal = { method: "PATCH", table: "item" };
  await expect(attach(client, company, model)).rejects.toThrow(/link/i);
  objects.add(`temp-staging/${model.stagedPath}`);
  expect(await attach(client, company, model)).toMatchObject({
    modelUploadId: model.sourceId
  });

  expect((await itemOf(company)).modelUploadId).toBe(model.sourceId);
  expect(await modelsOf(company)).toHaveLength(2);
  expect(moves.length - moved).toBe(1);
});

// Reading a failed lookup as "no prior model" would repoint the item without
// keeping what it has.
test("a failed prior model lookup changes nothing", async ({
  client,
  company
}) => {
  const prior = await onEarlierGeneration(company);
  const model = staged(company);

  refusal = { method: "GET", table: "modelUpload" };
  await expect(attach(client, company, model)).rejects.toThrow(/lookup/i);

  expect((await itemOf(company)).modelUploadId).toBe(prior);
  expect(await modelsOf(company)).toHaveLength(1);
  expect(objects.has(`temp-staging/${model.stagedPath}`)).toBe(true);
});

test("a release never goes onto another company's item", async ({
  client,
  company,
  otherCompany
}) => {
  const theirs = await onEarlierGeneration(otherCompany);
  const model = staged(company);

  await expect(
    attach(client, company, model, otherCompany.partId)
  ).rejects.toThrow(/item lookup failed/);

  expect((await itemOf(otherCompany)).modelUploadId).toBe(theirs);
  expect(await modelsOf(company)).toEqual([]);
  expect(objects.has(`temp-staging/${model.stagedPath}`)).toBe(true);
});
