// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type AttachOnshapeAssetsInput,
  attachOnshapeAssetsToItem
} from "./onshape-attach";

type Row = Record<string, unknown>;
type TableName = "company" | "item" | "modelUpload" | "document";
type QueryError = { code?: string; message: string };

// Stateful query/storage fake: exercise persisted state across redelivery,
// partial failures and overlapping uploads, rather than asserting one payload.
function database() {
  const tables: Record<TableName, Row[]> = {
    company: [{ id: "company", companyGroupId: "group" }],
    item: [
      {
        id: "item",
        companyId: "company",
        modelUploadId: "onshape-legacy",
        thumbnailPath: null
      }
    ],
    // A fully-optimized prior Onshape generation: its "onshape-" id is what marks
    // it as a superseded auto-generated artifact rather than user data.
    modelUpload: [
      {
        id: "onshape-legacy",
        companyId: "company",
        name: "SADDLE.A.gltf",
        modelPath: "company/models/onshape-legacy.gltf.zst",
        size: 12880000,
        optimizedModelPath: "company/models/onshape-legacy/optimized.glb",
        optimizeStatus: "Success",
        thumbnailPath: "company/thumbnails/onshape-legacy.png"
      }
    ],
    document: []
  };
  const objects = new Map<string, Blob>();
  const uploads: string[] = [];
  const moves: string[] = [];
  const copies: string[] = [];
  const copiedFrom: string[] = [];
  const failures: { table: string; operation: string; error: QueryError }[] =
    [];
  const client = {
    from(table: TableName) {
      let operation = "select";
      let values: Row | undefined;
      const filters: Row = {};
      const execute = () => {
        const index = failures.findIndex(
          (f) => f.table === table && f.operation === operation
        );
        if (index >= 0)
          return { data: null, error: failures.splice(index, 1)[0]!.error };
        const rows = tables[table];
        const matching = rows.filter((row) =>
          Object.entries(filters).every(([key, value]) => row[key] === value)
        );
        if (operation === "insert") {
          if (rows.some((row) => row.id === values?.id && values?.id)) {
            return {
              data: null,
              error: { code: "23505", message: "duplicate key" }
            };
          }
          const inserted = { id: `document-${rows.length}`, ...values };
          rows.push(inserted);
          return { data: inserted, error: null };
        }
        if (operation === "update") {
          matching.forEach((row) => {
            Object.assign(row, values);
          });
        }
        return { data: matching[0] ?? null, error: null };
      };
      const query = {
        select: (_fields?: string) => query,
        eq: (key: string, value: unknown) => {
          filters[key] = value;
          return query;
        },
        limit: (_count: number) => query,
        insert: (row: Row) => {
          operation = "insert";
          values = row;
          return query;
        },
        update: (row: Row) => {
          operation = "update";
          values = row;
          return query;
        },
        single: async () => execute(),
        maybeSingle: async () => execute(),
        then: (resolve: (result: ReturnType<typeof execute>) => unknown) =>
          Promise.resolve(execute()).then(resolve)
      };
      return query;
    },
    storage: {
      from(bucket: string) {
        return {
          upload: async (
            path: string,
            blob: Blob,
            options: { upsert?: boolean }
          ) => {
            const key = `${bucket}/${path}`;
            uploads.push(key);
            if (objects.has(key) && !options.upsert) {
              return {
                error: {
                  statusCode: "409",
                  message: "The resource already exists"
                }
              };
            }
            objects.set(key, blob);
            return { data: { path }, error: null };
          },
          copy: async (source: string, target: string) => {
            copies.push(target);
            copiedFrom.push(source);
            return { error: null };
          },
          move: async (from: string, to: string) => {
            const [source, target] = [`${bucket}/${from}`, `${bucket}/${to}`];
            if (!objects.has(source)) {
              return { error: { message: "Object not found" } };
            }
            if (objects.has(target)) {
              return { error: { message: "The resource already exists" } };
            }
            moves.push(target);
            objects.set(target, objects.get(source)!);
            objects.delete(source);
            return { data: { message: "Successfully moved" }, error: null };
          },
          info: async (path: string) =>
            objects.has(`${bucket}/${path}`)
              ? { data: { name: path }, error: null }
              : { data: null, error: { message: "Object not found" } },
          remove: async (paths: string[]) => {
            for (const path of paths) objects.delete(`${bucket}/${path}`);
            return { data: [], error: null };
          }
        };
      }
    }
  };
  return {
    client: client as unknown as Parameters<
      typeof attachOnshapeAssetsToItem
    >[0],
    tables,
    objects,
    uploads,
    moves,
    copies,
    copiedFrom,
    failures
  };
}

const STAGED = "company/models/onshape-fetch-t1.step";

const input = {
  companyId: "company",
  createdBy: "user",
  itemId: "item",
  sourceDocument: "Part" as const,
  model: {
    fileName: "SADDLE.A.step",
    stagedPath: STAGED,
    size: 22,
    contentHash: "content-1",
    sourceId: "onshape-part-v2"
  }
};

/** Stage the export (as the assembler's fetch would), then attach it. */
function attach(
  db: ReturnType<typeof database>,
  args: AttachOnshapeAssetsInput,
  bytes = "selected part geometry"
) {
  if (args.model) {
    db.objects.set(`temp-staging/${args.model.stagedPath}`, new Blob([bytes]));
  }
  return attachOnshapeAssetsToItem(db.client, args, async () => "temp-staging");
}

describe("immutable released-part attachments", () => {
  it("replaces a bad generation while keeping item data and the prior model intact", async () => {
    const db = database();
    const prior = structuredClone(db.tables.modelUpload[0]);
    const result = await attach(db, input);
    expect(result.modelUploadId).toBe(input.model.sourceId);
    expect(db.tables.item[0]).toEqual({
      id: "item",
      companyId: "company",
      modelUploadId: input.model.sourceId,
      thumbnailPath: null
    });
    expect(db.tables.modelUpload[0]).toEqual(prior);
    expect(db.tables.modelUpload[1]).toMatchObject({
      id: input.model.sourceId,
      modelPath: "company/models/onshape-part-v2.step",
      size: 22,
      originalSize: 22
    });
    expect(db.copies).toEqual([]);
    expect(db.tables.document).toEqual([]);
    expect(result.preservedPriorModelAsDocument).toBe(false);
  });

  it("recovers a failed item link using the already-created source model", async () => {
    const db = database();
    db.failures.push({
      table: "item",
      operation: "update",
      error: { message: "link unavailable" }
    });
    await expect(attach(db, input)).rejects.toThrow(/link/i);
    const result = await attach(db, input);
    expect(result.modelUploadId).toBe(input.model.sourceId);
    expect(db.tables.modelUpload).toHaveLength(2);
    expect(db.moves).toHaveLength(1);
  });

  // A non-"onshape-" id marks a manually uploaded model, which must be preserved.
  function withManualPriorModel(db: ReturnType<typeof database>, name: string) {
    db.tables.modelUpload[0]!.id = "manual-model";
    db.tables.modelUpload[0]!.name = name;
    db.tables.item[0]!.modelUploadId = "manual-model";
  }

  // The fixture's prior model is a zstd-compacted mesh: no original is left,
  // so the kept file is the compressed copy and is named so.
  it("keeps the uploaded STEP file, not its compacted copy, when an export replaces it", async () => {
    const db = database();
    withManualPriorModel(db, "bracket.step");
    Object.assign(db.tables.modelUpload[0]!, {
      modelPath: "company/models/manual-model.xbf.zst",
      originalPath: "company/models/manual-model.step",
      size: 900,
      originalSize: 4782
    });
    const result = await attach(db, input);
    expect(result.preservedPriorModelAsDocument).toBe(true);
    expect(db.copiedFrom).toEqual(["company/models/manual-model.step"]);
    expect(db.copies).toEqual(["company/parts/item/bracket.step"]);
    expect(db.tables.document[0]).toMatchObject({
      name: "bracket.step",
      size: 4782
    });
  });

  it("preserves a manual model sharing the released export's filename", async () => {
    const db = database();
    // Same filename as the incoming release — filename is not provenance, so the
    // manual model must still be preserved rather than silently relinked away.
    withManualPriorModel(db, input.model.fileName);
    const result = await attach(db, input);
    expect(result.modelUploadId).toBe(input.model.sourceId);
    expect(result.preservedPriorModelAsDocument).toBe(true);
    expect(db.copies).toEqual(["company/parts/item/SADDLE.A.step.zst"]);
    expect(db.tables.document).toHaveLength(1);
  });

  it("checks lookup failures instead of treating them as absent prior models", async () => {
    const db = database();
    db.failures.push({
      table: "modelUpload",
      operation: "select",
      error: { message: "database unavailable" }
    });
    await expect(attach(db, input)).rejects.toThrow(/lookup/i);
    expect(db.tables.item[0]!.modelUploadId).toBe("onshape-legacy");
    expect(db.moves).toEqual([]);
  });

  it("does not list a source-less export's earlier in-place sync as a document", async () => {
    const db = database();
    const { sourceId: _sourceId, ...model } = input.model;
    // A row the in-place path wrote: a plain id, the export's own file name.
    withManualPriorModel(db, model.fileName);
    const result = await attach(db, {
      ...input,
      model
    });
    expect(result.preservedPriorModelAsDocument).toBe(false);
    expect(db.tables.document).toEqual([]);
    expect(db.tables.modelUpload[0]!.id).toBe("manual-model");
    expect(db.tables.item[0]!.modelUploadId).toBe(result.modelUploadId);
  });

  it("reads and changes no other company's item or model of the same ids", async () => {
    const db = database();
    withManualPriorModel(db, "Ours.step");
    const theirItem: Row = {
      id: "item",
      companyId: "other",
      modelUploadId: null,
      thumbnailPath: null
    };
    const theirModel: Row = {
      ...db.tables.modelUpload[0],
      companyId: "other",
      name: "Theirs.step"
    };
    const before = structuredClone([theirItem, theirModel]);
    // First, so a read that drops the company finds theirs.
    db.tables.item.unshift(theirItem);
    db.tables.modelUpload.unshift(theirModel);

    const result = await attach(db, input);

    expect([theirItem, theirModel]).toEqual(before);
    expect(db.tables.item[1]!.modelUploadId).toBe(result.modelUploadId);
    // Our prior model is the one kept as a document.
    expect(db.tables.document.map((row) => row.name)).toEqual([
      "Ours.step.zst"
    ]);
  });
});
