// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  rewriteDocumentEditRowKeys,
  rewriteIds,
  rewritePhotoCaptureImages
} from "./company-backup.transforms";

describe("rewriteDocumentEditRowKeys", () => {
  const rewrite = new Map([["old", "new"]]);
  const settings = {
    text: { title: "Order" },
    valueEdits: {
      document: { "order.date": "Soon" },
      rows: {
        "line:old": { "line.details": "One" },
        "line:kept": { "line.details": "Two" }
      }
    }
  };
  const rewritten = {
    ...settings,
    valueEdits: {
      ...settings.valueEdits,
      rows: {
        "line:new": { "line.details": "One" },
        "line:kept": { "line.details": "Two" }
      }
    }
  };

  it("follows the restore's ids in a row's key", () => {
    expect(rewriteDocumentEditRowKeys(settings, rewrite)).toEqual(rewritten);
  });

  it("keeps the shape it was given: a backup holds JSON as text", () => {
    expect(
      JSON.parse(
        rewriteDocumentEditRowKeys(JSON.stringify(settings), rewrite) as string
      )
    ).toEqual(rewritten);
  });

  it("leaves settings with no changed row values alone", () => {
    const plain = { text: { title: "Order" } };
    expect(rewriteDocumentEditRowKeys(plain, rewrite)).toBe(plain);
    expect(rewriteDocumentEditRowKeys(null, rewrite)).toBeNull();
  });
});

describe("rewriteIds", () => {
  const rewrite = new Map([
    ["old-receipt", "new-receipt"],
    ["old-line", "new-line"]
  ]);

  it("rewrites an id as a value, inside a key and deeper down, and nothing else", () => {
    expect(
      rewriteIds(
        {
          Receipt: "old-receipt",
          "Operation old-line": { at: "2026-01-01", lines: ["old-line"] },
          Job: "other-job",
          Unit: 3,
          Supplier: null
        },
        rewrite
      )
    ).toEqual({
      Receipt: "new-receipt",
      "Operation new-line": { at: "2026-01-01", lines: ["new-line"] },
      Job: "other-job",
      Unit: 3,
      Supplier: null
    });
  });

  it("rewrites an id that is part of a text, but not one that only starts it", () => {
    expect(rewriteIds("receipt:old-line", rewrite)).toBe("receipt:new-line");
    expect(rewriteIds("receipt:old-line-2", rewrite)).toBe(
      "receipt:old-line-2"
    );
  });
});

describe("rewritePhotoCaptureImages", () => {
  const photoCaptures = {
    keepFullResolution: false,
    items: [
      {
        id: "a",
        label: "Front",
        required: true,
        referenceImagePath: "co_1/parts/x.jpg"
      },
      { id: "b", label: "Top", required: false, referenceImagePath: null }
    ]
  };
  const moveCompany = (path: string) => path.replace(/^co_1\//, "co_2/");

  it("moves each reference image to the restored company", () => {
    expect(rewritePhotoCaptureImages(photoCaptures, moveCompany)).toEqual({
      ...photoCaptures,
      items: [
        { ...photoCaptures.items[0], referenceImagePath: "co_2/parts/x.jpg" },
        photoCaptures.items[1]
      ]
    });
  });

  it("keeps the shape it was given: a backup holds JSON as text", () => {
    const text = rewritePhotoCaptureImages(
      JSON.stringify(photoCaptures),
      moveCompany
    );
    expect(typeof text).toBe("string");
    expect(JSON.parse(text as string).items[0].referenceImagePath).toBe(
      "co_2/parts/x.jpg"
    );
  });

  it("leaves a step with no photo captures alone", () => {
    expect(rewritePhotoCaptureImages(null, moveCompany)).toBeNull();
  });
});
