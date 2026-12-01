// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  checkStepFiles,
  isCurrentStepFile,
  type PhotoCapture,
  photoCapturesSchema,
  stepPhotoCaptures
} from "./photo-captures";

const prefix = "co_1/job/op_1/step_1/";

// The customer's C-OP4 slide: 6 required views in a fixed order.
const cop4Labels = [
  "Aligned with Weld",
  "Clocked 90° to right",
  "Clocked 180° to right",
  "Clocked 270° to right",
  "Top View",
  "Down View"
];
const capture = (id: string, label: string, required = true): PhotoCapture => ({
  id,
  label,
  required,
  referenceImagePath: null
});
const cop4 = {
  items: cop4Labels.map((label, i) => capture(`pc_${i + 1}`, label)),
  keepFullResolution: false
};
const fileFor = (
  photoCaptureId: string | null,
  name = `${photoCaptureId}.jpg`
) => ({ path: `${prefix}${name}`, fileName: name, photoCaptureId });

describe("checkStepFiles", () => {
  it("stores the C-OP4 photos in list order with their labels", () => {
    const files = ["pc_6", "pc_5", "pc_4", "pc_3", "pc_2", "pc_1"].map((id) =>
      fileFor(id)
    );
    const result = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: cop4,
      files,
      pathPrefix: prefix
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.files.map((f) => [f.photoCaptureId, f.label, f.sortOrder])
    ).toEqual([
      ["pc_1", "Aligned with Weld", 0],
      ["pc_2", "Clocked 90° to right", 1],
      ["pc_3", "Clocked 180° to right", 2],
      ["pc_4", "Clocked 270° to right", 3],
      ["pc_5", "Top View", 4],
      ["pc_6", "Down View", 5]
    ]);
  });

  it("names every missing required photo, in list order", () => {
    const result = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: cop4,
      files: ["pc_1", "pc_2", "pc_3", "pc_4"].map((id) => fileFor(id)),
      pathPrefix: prefix
    });
    expect(result).toEqual({
      ok: false,
      refusal: "Take a photo for: Top View, Down View"
    });
  });

  it("lets an optional photo go untaken", () => {
    const result = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: {
        items: [capture("a", "Front"), capture("b", "Back", false)],
        keepFullResolution: false
      },
      files: [fileFor("a")],
      pathPrefix: prefix
    });
    expect(result).toEqual({
      ok: true,
      files: [{ ...fileFor("a"), label: "Front", sortOrder: 0 }]
    });
  });

  it("takes one photo labelled Photo on a step with no photo captures", () => {
    const one = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: null,
      files: [fileFor(null, "a.jpg")],
      pathPrefix: prefix
    });
    expect(one).toEqual({
      ok: true,
      files: [{ ...fileFor(null, "a.jpg"), label: "Photo", sortOrder: 0 }]
    });

    const two = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: null,
      files: [fileFor(null, "a.jpg"), fileFor(null, "b.jpg")],
      pathPrefix: prefix
    });
    expect(two).toEqual({ ok: false, refusal: "This step takes one photo" });
  });

  it("reads an older client's photo from the record value", () => {
    const result = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: null,
      files: [],
      legacyValue: `${prefix}old-photo.png`,
      pathPrefix: prefix
    });
    expect(result).toEqual({
      ok: true,
      files: [
        {
          path: `${prefix}old-photo.png`,
          fileName: "old-photo.png",
          photoCaptureId: null,
          label: "Photo",
          sortOrder: 0
        }
      ]
    });
  });

  it("refuses a record value in place of required photos", () => {
    const result = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: cop4,
      files: [],
      legacyValue: `${prefix}old-photo.png`,
      pathPrefix: prefix
    });
    expect(result).toEqual({
      ok: false,
      refusal: "A photo is not part of this step"
    });
  });

  it("refuses a file from another company's folder", () => {
    const result = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: null,
      files: [
        {
          path: "co_other/job/op_1/step_1/a.jpg",
          fileName: "a.jpg",
          photoCaptureId: null
        }
      ],
      pathPrefix: prefix
    });
    expect(result).toEqual({
      ok: false,
      refusal: "A photo is not part of this step"
    });
  });

  it("refuses a path that climbs out of the step's folder", () => {
    const result = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: null,
      files: [
        {
          path: `${prefix}../../../co_other/a.jpg`,
          fileName: "a.jpg",
          photoCaptureId: null
        }
      ],
      pathPrefix: prefix
    });
    expect(result).toEqual({
      ok: false,
      refusal: "A photo is not part of this step"
    });
  });

  it("takes no photos on a step that is not an Inspection", () => {
    expect(
      checkStepFiles({
        stepType: "Checkbox",
        photoCaptures: null,
        files: [fileFor(null, "a.jpg")],
        pathPrefix: prefix
      })
    ).toEqual({ ok: false, refusal: "This step takes no photos" });

    expect(
      checkStepFiles({
        stepType: "Checkbox",
        photoCaptures: null,
        files: [],
        pathPrefix: prefix
      })
    ).toEqual({ ok: true, files: [] });
  });

  it("refuses two photos for one view", () => {
    const result = checkStepFiles({
      stepType: "Inspection",
      photoCaptures: cop4,
      files: [fileFor("pc_1", "a.jpg"), fileFor("pc_1", "b.jpg")],
      pathPrefix: prefix
    });
    expect(result).toEqual({
      ok: false,
      refusal: "Take one photo for each view"
    });
  });
});

describe("photoCapturesSchema", () => {
  it("refuses more than 10 photos", () => {
    const items = Array.from({ length: 11 }, (_, i) =>
      capture(`pc_${i}`, `View ${i}`)
    );
    const result = photoCapturesSchema.safeParse({
      items,
      keepFullResolution: false
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toContain(
      "A step can have at most 10 photos"
    );
  });

  it("refuses two labels that differ only in case and spaces", () => {
    const result = photoCapturesSchema.safeParse({
      items: [capture("a", "Front"), capture("b", " front ")],
      keepFullResolution: false
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toContain(
      "Each photo needs a different label"
    );
  });

  it("keeps full resolution off when the setting is missing", () => {
    const result = photoCapturesSchema.safeParse({
      items: [capture("a", "Front")]
    });
    expect(result.success).toBe(true);
    expect(result.data?.keepFullResolution).toBe(false);
  });
});

describe("stepPhotoCaptures", () => {
  it("clears the list when the step is no longer an Inspection", () => {
    expect(stepPhotoCaptures("Checkbox", cop4)).toBeNull();
  });

  it("leaves the stored list alone when the save did not send one", () => {
    expect(stepPhotoCaptures("Inspection", undefined)).toBeUndefined();
    expect(stepPhotoCaptures(undefined, undefined)).toBeUndefined();
  });

  it("stores an emptied list as null", () => {
    expect(
      stepPhotoCaptures("Inspection", { items: [], keepFullResolution: false })
    ).toBeNull();
  });

  it("keeps full resolution on a step with no photo captures", () => {
    const value = { items: [], keepFullResolution: true };
    expect(stepPhotoCaptures("Inspection", value)).toBe(value);
  });
});

describe("isCurrentStepFile", () => {
  it("is current while the step still lists its view", () => {
    expect(isCurrentStepFile(cop4, "pc_3")).toBe(true);
  });

  it("is history once the engineer removed its view", () => {
    expect(isCurrentStepFile(cop4, "pc_removed")).toBe(false);
  });

  it("treats the single optional photo as history once the step lists views", () => {
    expect(isCurrentStepFile(cop4, null)).toBe(false);
    expect(isCurrentStepFile(null, null)).toBe(true);
  });

  it("treats a view's photo as history once the step lists no views", () => {
    expect(isCurrentStepFile(null, "pc_1")).toBe(false);
  });
});
