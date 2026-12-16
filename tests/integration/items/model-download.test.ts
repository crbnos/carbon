// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Downloading a model hands over the file the customer uploaded, never the
// compacted copy made from it, which no CAD tool opens. ERP and MES have a route
// each, with one rule. The rows of storage.objects are what they look up; no
// file is read.

import { TEMP_STAGING_BUCKET } from "@carbon/files";
import { loader as mes } from "@mes/routes/api+/model.download.$modelUploadId";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { localEnv } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, vi } from "vitest";
import { loader as erp } from "~/routes/api+/model.download.$modelUploadId";

// The gateway knows the local stack's anonymous key, not the stub the app holds.
beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const headers = new Headers(init?.headers);
    if (headers.get("apikey") === "test") {
      headers.set("apikey", localEnv().SUPABASE_ANON_KEY!);
    }
    return network(input, { ...init, headers });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** A model of the company. `stored` says which file each bucket holds. */
async function model(
  f: Company,
  {
    modelPath,
    originalPath = null,
    stored
  }: {
    modelPath: string;
    originalPath?: string | null;
    stored: { company?: string[]; staging?: string[] };
  }
) {
  const key = (file: string) => `${f.companyId}/models/${file}`;
  const objects = [
    ...(stored.company ?? []).map((file) => [f.companyId, file]),
    ...(stored.staging ?? []).map((file) => [TEMP_STAGING_BUCKET, file])
  ];
  for (const [bucket, file] of objects) {
    await sql`INSERT INTO storage.buckets (id, name) VALUES (${bucket}, ${bucket}) ON CONFLICT DO NOTHING`.execute(
      f.db
    );
    await sql`INSERT INTO storage.objects (bucket_id, name) VALUES (${bucket}, ${key(file!)})`.execute(
      f.db
    );
  }
  const { id } = await f.db
    .insertInto("modelUpload")
    .values({
      modelPath: key(modelPath),
      originalPath: originalPath === null ? null : key(originalPath),
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

/** Where an employee of the company is sent for a model, or the refusal.
 *  `alsoIn` is another company they work in. */
async function download(
  f: Company,
  route: typeof erp,
  modelUploadId: string,
  alsoIn?: Company
) {
  const { headers, userId } = await employeeSession(f, [
    { module: "Parts", page: "parts.parts", level: "View" }
  ]);
  if (alsoIn) {
    await seedBatch(alsoIn, (trx) =>
      trx
        .insertInto("userToCompany")
        .values({ userId, companyId: alsoIn.companyId, role: "employee" })
        .execute()
    );
  }
  const thrown = await route({
    params: { modelUploadId },
    request: new Request("http://localhost/api/model/download", { headers }),
    context: {}
  } as never).catch((response: unknown) => response);
  if (!(thrown instanceof Response)) throw thrown;
  return thrown.headers.get("Location") ?? thrown.status;
}

describe.each([
  ["ERP", erp],
  ["MES", mes]
])("the %s download", (_, route) => {
  test("hands over the kept original, not the compacted copy", async ({
    company
  }) => {
    const id = await model(company, {
      modelPath: "a.xbf.zst",
      originalPath: "a.step",
      stored: { company: ["a.xbf.zst", "a.step"] }
    });

    expect(await download(company, route, id)).toBe(
      `/file/preview/${company.companyId}/${company.companyId}/models/a.step`
    );
  });

  test("hands over a mesh kept in its own format, which opens once unpacked", async ({
    company
  }) => {
    const id = await model(company, {
      modelPath: "a.stl.zst",
      stored: { company: ["a.stl.zst"] }
    });

    expect(await download(company, route, id)).toBe(
      `/file/preview/${company.companyId}/${company.companyId}/models/a.stl.zst`
    );
  });

  test("finds a file still in staging, and prefers the company's own copy", async ({
    company
  }) => {
    const staged = await model(company, {
      modelPath: "staged.step",
      stored: { staging: ["staged.step"] }
    });
    const both = await model(company, {
      modelPath: "both.step",
      stored: { staging: ["both.step"], company: ["both.step"] }
    });

    expect(await download(company, route, staged)).toBe(
      `/file/preview/temp-staging/${company.companyId}/models/staged.step`
    );
    expect(await download(company, route, both)).toBe(
      `/file/preview/${company.companyId}/${company.companyId}/models/both.step`
    );
  });

  test("has nothing to hand over when only the compacted copy was kept", async ({
    company
  }) => {
    const id = await model(company, {
      modelPath: "legacy.xbf.zst",
      stored: { company: ["legacy.xbf.zst"] }
    });

    expect(await download(company, route, id)).toBe(404);
  });

  test("answers not found for a file storage does not hold", async ({
    company
  }) => {
    const id = await model(company, { modelPath: "gone.step", stored: {} });

    expect(await download(company, route, id)).toBe(404);
  });

  test("answers not found for another company's model, even one the caller also works in", async ({
    company,
    otherCompany
  }) => {
    const id = await model(otherCompany, {
      modelPath: "a.step",
      stored: { staging: ["a.step"] }
    });

    expect(await download(company, route, id)).toBe(404);
    expect(await download(company, route, id, otherCompany)).toBe(404);
  });
});
