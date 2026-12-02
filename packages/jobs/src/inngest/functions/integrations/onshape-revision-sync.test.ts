// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { OnshapeRevision } from "@carbon/ee/onshape";
import { describe, expect, it } from "vitest";
import { backfillElementInput } from "./onshape-backfill";
import {
  type OnshapeRevisionSyncInput,
  pickReleasedRevision
} from "./onshape-revision-sync";

// Which Carbon item a released revision goes onto is in the ERP's database
// tests (onshape-revisions.test.ts).

const input: OnshapeRevisionSyncInput = {
  companyId: "carbon-company",
  userId: "user",
  partNumber: "SADDLE",
  documentId: "document",
  versionId: "version",
  elementId: "studio",
  elementType: 0,
  revisionId: "revision-id"
};

const released = (
  overrides: Partial<OnshapeRevision> = {}
): OnshapeRevision => ({
  id: "revision-id",
  partNumber: "SADDLE",
  revision: "A",
  documentId: "document",
  versionId: "version",
  elementId: "studio",
  elementType: 0,
  isObsolete: false,
  ...overrides
});

describe("pickReleasedRevision", () => {
  it("picks the one revision that is exactly the one released", () => {
    const exact = released();
    expect(
      pickReleasedRevision(
        [released({ id: "other", elementId: "other" }), exact],
        input
      )
    ).toEqual({ revision: exact });
  });

  // The webhook is only a hint: never another element of the same version, or
  // another document's.
  it.each([
    { documentId: "wrong-document" },
    { versionId: "wrong-version" },
    { elementId: "wrong-element" },
    { id: "wrong-revision-id" },
    { partNumber: "wrong-number" },
    { elementType: 1 },
    { isObsolete: true }
  ])("finds none when only %o differs", (mismatch) => {
    expect(pickReleasedRevision([released(mismatch)], input)).toEqual({
      skippedReason: "revision-not-found"
    });
  });

  it("refuses to guess between two the event does not tell apart", () => {
    const two = [released(), released({ id: "other" })];
    expect(
      pickReleasedRevision(two, { ...input, revisionId: undefined })
    ).toEqual({ skippedReason: "ambiguous-revision" });
    expect(pickReleasedRevision(two, input)).toEqual({ revision: two[0] });
  });
});

describe("backfillElementInput", () => {
  it("exports the released part and configuration", () => {
    expect(
      backfillElementInput(input, {
        kind: "model",
        label: "model SADDLE rev A",
        itemId: "item",
        documentId: "document",
        versionId: "version",
        elementId: "studio",
        modelElementKind: "partstudio",
        partId: "saddle-part",
        configuration: "Size=Large",
        assetBaseName: "SADDLE.A"
      })
    ).toEqual({
      companyId: "carbon-company",
      userId: "user",
      itemId: "item",
      sourceDocument: "Part",
      documentId: "document",
      versionId: "version",
      modelElementId: "studio",
      modelElementKind: "partstudio",
      partId: "saddle-part",
      configuration: "Size=Large",
      assetBaseName: "SADDLE.A"
    });
  });
});
