// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Drawing a model's thumbnail again is open to every employee, but clearing a
// part's own thumbnail so the render shows is a part edit.

import { createServiceContext } from "@carbon/api/service-fn.server";
import {
  createCompany,
  type Company,
  seed,
  USER
} from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test as base } from "@tests/helpers/test";
import { describe } from "vitest";
import { regenerateModelThumbnail } from "~/modules/documents/documents.server";

const ownThumbnail = (company: Company) =>
  `${company.companyId}/thumbnails/${company.partId}/own.png`;

/** A company whose part has a model, and the part's own thumbnail if `own`. */
async function createModelledPart(db: Db, own: boolean) {
  const f = await createCompany(db);
  const modelUploadId = `${f.prefix}-model`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("modelUpload")
      .values({
        id: modelUploadId,
        modelPath: `${f.companyId}/models/${modelUploadId}.step`,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("item")
      .set({ modelUploadId, thumbnailPath: own ? ownThumbnail(f) : null })
      .where("id", "=", f.partId)
      .where("companyId", "=", f.companyId)
      .execute();
  });
  return { ...f, modelUploadId };
}

type ModelledPart = Awaited<ReturnType<typeof createModelledPart>>;

const test = base.extend(
  "regenerate",
  ({ client }) =>
    (
      part: ModelledPart,
      partsUpdate: string[],
      modelUploadId = part.modelUploadId
    ) =>
      regenerateModelThumbnail(
        createServiceContext({
          actor: {
            type: "user",
            role: "employee",
            userId: USER,
            permissions: {
              "parts.parts": {
                view: [part.companyId],
                create: [],
                update: partsUpdate,
                delete: []
              }
            }
          },
          company: { id: part.companyId, groupId: part.groupId },
          caller: client,
          system: () => client,
          pg: () => part.db,
          kv: () => {
            throw new Error("Not read here");
          }
        }),
        { modelUploadId }
      )
);

const partThumbnail = async (company: Company) =>
  (
    await company.db
      .selectFrom("item")
      .select("thumbnailPath")
      .where("id", "=", company.partId)
      .executeTakeFirstOrThrow()
  ).thumbnailPath;

const renders = (modelId: string) => receivedEvents({ modelId });

describe("regenerateModelThumbnail", () => {
  test("refuses to replace a part's own thumbnail without parts update", async ({
    regenerate,
    db
  }) => {
    const part = await createModelledPart(db, true);
    const result = await regenerate(part, []);

    expect(result).toBeRefused({
      category: "forbidden",
      reason: {
        code: "needsAccess",
        values: {
          pages: [{ page: "parts.parts", level: "Edit" }],
          match: "all"
        }
      }
    });
    expect(await partThumbnail(part)).toBe(ownThumbnail(part));
    expect(await renders(part.modelUploadId)).toEqual([]);
  });

  test("clears the part's thumbnail and draws the model's with parts update", async ({
    regenerate,
    db
  }) => {
    const part = await createModelledPart(db, true);
    const result = await regenerate(part, [part.companyId]);

    expect(result).toBeOk();
    expect(await partThumbnail(part)).toBeNull();
    expect(await renders(part.modelUploadId)).toEqual([
      expect.objectContaining({
        data: { modelId: part.modelUploadId, companyId: part.companyId }
      })
    ]);
  });

  test("draws the model's thumbnail for any employee when no part has its own", async ({
    regenerate,
    db
  }) => {
    const part = await createModelledPart(db, false);
    const result = await regenerate(part, []);

    expect(result).toBeOk();
    expect(await renders(part.modelUploadId)).toHaveLength(1);
  });

  test("refuses a model of another company", async ({ regenerate, db }) => {
    const part = await createModelledPart(db, false);
    const other = await createModelledPart(db, true);
    const result = await regenerate(
      part,
      [part.companyId],
      other.modelUploadId
    );

    expect(result).toBeRefused({ category: "notFound" });
    expect(await partThumbnail(other)).toBe(ownThumbnail(other));
    expect(await renders(other.modelUploadId)).toEqual([]);
  });
});
