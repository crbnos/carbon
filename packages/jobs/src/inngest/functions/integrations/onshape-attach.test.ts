// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { priorModelPreservation } from "./onshape-attach";

const released = { fileName: "SADDLE.A.step", sourceId: "onshape-part-v2" };

/** A model a person uploaded, compacted: only the zstd copy is left. */
const manual = (
  overrides: Partial<
    NonNullable<Parameters<typeof priorModelPreservation>[0]>
  > = {}
) => ({
  id: "manual-model",
  name: "bracket.step",
  modelPath: "company/models/manual-model.gltf.zst",
  originalPath: null,
  size: 12880000,
  originalSize: null,
  ...overrides
});

describe("keeping an item's prior model when an export replaces it", () => {
  it("keeps the uploaded file, not its compacted copy, when the upload is still there", () => {
    expect(
      priorModelPreservation(
        manual({
          modelPath: "company/models/manual-model.xbf.zst",
          originalPath: "company/models/manual-model.step",
          size: 900,
          originalSize: 4782
        }),
        released,
        "company",
        "item"
      )
    ).toEqual({
      sourcePath: "company/models/manual-model.step",
      name: "bracket.step",
      path: "company/parts/item/bracket.step",
      size: 4782
    });
  });

  // With no original left, the kept file is the zstd copy and is named so.
  it("keeps the compacted copy, named as one, when no upload is left", () => {
    expect(
      priorModelPreservation(manual(), released, "company", "item")
    ).toEqual({
      sourcePath: "company/models/manual-model.gltf.zst",
      name: "bracket.step.zst",
      path: "company/parts/item/bracket.step.zst",
      size: 12880000
    });
  });

  // A file name is not provenance: a person's upload may share it.
  it("keeps a manual model sharing the released export's file name", () => {
    expect(
      priorModelPreservation(
        manual({ name: released.fileName }),
        released,
        "company",
        "item"
      )
    ).toMatchObject({ path: "company/parts/item/SADDLE.A.step.zst" });
  });

  it("does not keep an earlier Onshape generation", () => {
    expect(
      priorModelPreservation(
        manual({ id: "onshape-legacy" }),
        released,
        "company",
        "item"
      )
    ).toBeNull();
  });

  // Those syncs refreshed one plain-id row in place, so the prefix cannot mark them.
  it("does not keep a source-less export's earlier sync of the same file", () => {
    expect(
      priorModelPreservation(
        manual({ name: released.fileName }),
        { fileName: released.fileName },
        "company",
        "item"
      )
    ).toBeNull();
  });

  it("keeps nothing when the item had no model", () => {
    expect(
      priorModelPreservation(null, released, "company", "item")
    ).toBeNull();
  });
});
