// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Drawing a model's thumbnail again is open to every employee, but clearing a
// part's own thumbnail so the render shows is a part edit.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { describe, expect } from "vitest";
import { regenerateModelThumbnail } from "~/modules/documents/documents.server";
import { receivedEvents } from "../inngest-receiver";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  USER
} from "./fixtures/always-post";
import { postgrestTest } from "./fixtures/local-supabase";

const ownThumbnail = (f: Fixture) =>
  `${f.companyId}/thumbnails/${f.partId}/own.png`;

/** A company whose part has a model, and the part's own thumbnail if `own`. */
async function modelledPart(own: boolean) {
  const f = await alwaysPostFixture();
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

type ModelledPart = Awaited<ReturnType<typeof modelledPart>>;

const thumbnailTest = (
  name: string,
  own: boolean,
  fn: (
    f: ModelledPart,
    regenerate: (
      partsUpdate: string[],
      modelUploadId?: string
    ) => ReturnType<typeof regenerateModelThumbnail>
  ) => Promise<void>
) =>
  postgrestTest(name, async (client) => {
    const f = await modelledPart(own);
    try {
      await fn(f, (partsUpdate, modelUploadId = f.modelUploadId) =>
        regenerateModelThumbnail(
          createServiceContext({
            actor: {
              type: "user",
              role: "employee",
              userId: USER,
              permissions: {
                "parts.parts": {
                  view: [f.companyId],
                  create: [],
                  update: partsUpdate,
                  delete: []
                }
              }
            },
            company: { id: f.companyId, groupId: f.groupId },
            caller: client,
            system: () => client,
            pg: () => f.db,
            kv: () => {
              throw new Error("Not read here");
            }
          }),
          { modelUploadId }
        )
      );
    } finally {
      await f.cleanup();
    }
  });

const partThumbnail = async (f: Fixture) =>
  (
    await f.db
      .selectFrom("item")
      .select("thumbnailPath")
      .where("id", "=", f.partId)
      .executeTakeFirstOrThrow()
  ).thumbnailPath;

const renders = (modelId: string) => receivedEvents({ modelId });

describe("regenerateModelThumbnail", () => {
  thumbnailTest(
    "refuses to replace a part's own thumbnail without parts update",
    true,
    async (f, regenerate) => {
      const result = await regenerate([]);

      expect(result.error?.category).toBe("forbidden");
      expect(await partThumbnail(f)).toBe(ownThumbnail(f));
      expect(await renders(f.modelUploadId)).toEqual([]);
    }
  );

  thumbnailTest(
    "clears the part's thumbnail and draws the model's with parts update",
    true,
    async (f, regenerate) => {
      const result = await regenerate([f.companyId]);

      expect(result.error).toBeNull();
      expect(await partThumbnail(f)).toBeNull();
      expect(await renders(f.modelUploadId)).toEqual([
        expect.objectContaining({
          data: { modelId: f.modelUploadId, companyId: f.companyId }
        })
      ]);
    }
  );

  thumbnailTest(
    "draws the model's thumbnail for any employee when no part has its own",
    false,
    async (f, regenerate) => {
      const result = await regenerate([]);

      expect(result.error).toBeNull();
      expect(await renders(f.modelUploadId)).toHaveLength(1);
    }
  );

  thumbnailTest(
    "refuses a model of another company",
    false,
    async (f, regenerate) => {
      const other = await modelledPart(true);
      try {
        const result = await regenerate([f.companyId], other.modelUploadId);

        expect(result.error?.category).toBe("notFound");
        expect(await partThumbnail(other)).toBe(ownThumbnail(other));
        expect(await renders(other.modelUploadId)).toEqual([]);
      } finally {
        await other.cleanup();
      }
    }
  );
});
