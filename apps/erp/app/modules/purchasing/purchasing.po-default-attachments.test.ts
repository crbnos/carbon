// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it, vi } from "vitest";
import { getDefaultAttachmentsForPO } from "~/modules/purchasing/purchasing.service";

const prefix = "co1/default-attachments";

// A storage client whose company bucket holds `folders` (prefix → sub-folder
// names) and `files` (prefix → file names); the legacy bucket is empty.
function fakeClient(
  folders: Record<string, string[]>,
  files: Record<string, string[]>,
  failing: string[] = []
) {
  const listV2 = (bucket: string) =>
    vi.fn(async ({ prefix: path }: { prefix: string }) => {
      if (failing.includes(path)) {
        return { data: null, error: { message: "storage down" } };
      }
      if (bucket !== "co1") {
        return {
          data: { hasNext: false, folders: [], objects: [] },
          error: null
        };
      }
      const key = path.replace(/\/$/, "");
      return {
        data: {
          hasNext: false,
          folders: (folders[key] ?? []).map((name) => ({
            key: `${key}/${name}`,
            name: `${key}/${name}/`
          })),
          objects: (files[key] ?? []).map((name) => ({
            key: `${key}/${name}`,
            name: `${key}/${name}`,
            id: `${key}/${name}`,
            metadata: { size: 2048 }
          }))
        },
        error: null
      };
    });
  const buckets = new Map<string, ReturnType<typeof listV2>>();
  const client = {
    storage: {
      from: (bucket: string) => {
        if (!buckets.has(bucket)) buckets.set(bucket, listV2(bucket));
        return { listV2: buckets.get(bucket) };
      }
    }
  };
  return client as never;
}

describe("getDefaultAttachmentsForPO", () => {
  it("answers the items that have default attachments", async () => {
    const client = fakeClient(
      { [`${prefix}/item`]: ["i2"] },
      { [`${prefix}/item/i2`]: ["spec.pdf"] }
    );

    const attachments = await getDefaultAttachmentsForPO(client, {
      companyId: "co1",
      supplierId: "s1",
      itemIds: ["i1", "i2", "i3"]
    });

    expect(attachments).toEqual([
      {
        source: "item",
        name: "spec.pdf",
        size: 2,
        path: `${prefix}/item/i2/spec.pdf`
      }
    ]);
  });

  it("still finds them when the item folder cannot be listed", async () => {
    const client = fakeClient({}, { [`${prefix}/item/i2`]: ["spec.pdf"] }, [
      `${prefix}/item/`
    ]);

    const attachments = await getDefaultAttachmentsForPO(client, {
      companyId: "co1",
      supplierId: null,
      itemIds: ["i1", "i2"]
    });

    expect(attachments.map((attachment) => attachment.path)).toEqual([
      `${prefix}/item/i2/spec.pdf`
    ]);
  });
});
