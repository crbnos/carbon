// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  defaultAttachmentFolders,
  defaultAttachmentsIn
} from "~/modules/purchasing/purchasing.service";

const prefix = "co1/default-attachments";
const po = { companyId: "co1", supplierId: "s1", itemIds: ["i1", "i2", "i3"] };

describe("the folders a PO's default attachments are in", () => {
  it("lists only the items that have a folder of default attachments", () => {
    const folders = defaultAttachmentFolders(po, {
      data: [
        { id: null, name: "i2" },
        { id: "file-1", name: "i3" }
      ],
      error: null
    });

    expect(folders).toEqual([
      { source: "company", path: `${prefix}/company` },
      { source: "supplier", path: `${prefix}/supplier/s1` },
      { source: "item", path: `${prefix}/item/i2` }
    ]);
  });

  it("lists every item when the item folder cannot be listed", () => {
    const folders = defaultAttachmentFolders(
      { ...po, supplierId: null, itemIds: ["i1", "i2"] },
      { data: null, error: { message: "storage down" } }
    );

    expect(folders).toEqual([
      { source: "company", path: `${prefix}/company` },
      { source: "item", path: `${prefix}/item/i1` },
      { source: "item", path: `${prefix}/item/i2` }
    ]);
  });
});

describe("a PO's default attachments", () => {
  it("are the files of each folder, sized in KB", () => {
    const attachments = defaultAttachmentsIn(
      [
        { source: "company", path: `${prefix}/company` },
        { source: "item", path: `${prefix}/item/i2` }
      ],
      [
        { data: null },
        {
          data: [
            { name: "spec.pdf", metadata: { size: 2048 } },
            { name: "note.txt", metadata: null }
          ]
        }
      ]
    );

    expect(attachments).toEqual([
      {
        source: "item",
        name: "spec.pdf",
        size: 2,
        path: `${prefix}/item/i2/spec.pdf`
      },
      {
        source: "item",
        name: "note.txt",
        size: null,
        path: `${prefix}/item/i2/note.txt`
      }
    ]);
  });
});
