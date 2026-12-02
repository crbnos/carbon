// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  checkStepFiles,
  isCurrentStepFile,
  type PhotoCapture,
  photoCapturesSchema,
  type StepFileInput,
  stepPhotoCaptures,
  submittedStepFiles
} from "./photo-captures";

const prefix = "co_1/job/op_1/step_1/";

// A six-view inspection: 6 required views in a fixed order.
const sixViewLabels = [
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
const sixViews = {
  items: sixViewLabels.map((label, i) => capture(`pc_${i + 1}`, label)),
  keepFullResolution: false
};
const fileFor = (
  photoCaptureId: string | null,
  name = `${photoCaptureId}.jpg`
) => ({ path: `${prefix}${name}`, photoCaptureId });

// Storage holds every submitted path as a JPEG unless a case says otherwise.
const check = (args: {
  stepType?: Parameters<typeof checkStepFiles>[0]["stepType"];
  photoCaptures: unknown;
  files: StepFileInput[];
  stored?: Map<string, string | null>;
  held?: { path: string; photoCaptureId: string | null }[];
}) =>
  checkStepFiles({
    stepType: "Inspection",
    pathPrefix: prefix,
    stored: new Map(args.files.map((file) => [file.path, "image/jpeg"])),
    ...args
  });

describe("checkStepFiles", () => {
  it("stores six photos in list order with their labels", () => {
    const result = check({
      photoCaptures: sixViews,
      files: ["pc_6", "pc_5", "pc_4", "pc_3", "pc_2", "pc_1"].map((id) =>
        fileFor(id)
      )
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
    expect(
      check({
        photoCaptures: sixViews,
        files: ["pc_1", "pc_2", "pc_3", "pc_4"].map((id) => fileFor(id))
      })
    ).toEqual({ ok: false, refusal: "Take a photo for: Top View, Down View" });
  });

  it("lets an optional photo go untaken, and takes the file's name and type from storage", () => {
    expect(
      check({
        photoCaptures: {
          items: [capture("a", "Front"), capture("b", "Back", false)],
          keepFullResolution: false
        },
        files: [fileFor("a", "shot 1.png")],
        stored: new Map([[`${prefix}shot 1.png`, "image/png"]])
      })
    ).toEqual({
      ok: true,
      files: [
        {
          path: `${prefix}shot 1.png`,
          photoCaptureId: "a",
          label: "Front",
          fileName: "shot 1.png",
          contentType: "image/png",
          sortOrder: 0
        }
      ]
    });
  });

  it("refuses a photo that was never uploaded", () => {
    expect(
      check({
        photoCaptures: null,
        files: [fileFor(null, "a.jpg")],
        stored: new Map()
      })
    ).toEqual({ ok: false, refusal: "A photo was not uploaded" });
  });

  it("refuses an upload that is not an image", () => {
    expect(
      check({
        photoCaptures: null,
        files: [fileFor(null, "a.pdf")],
        stored: new Map([[`${prefix}a.pdf`, "application/pdf"]])
      })
    ).toEqual({ ok: false, refusal: "A photo is not an image" });
  });

  it("takes one photo labelled Photo on a step with no photo captures", () => {
    const one = check({ photoCaptures: null, files: [fileFor(null, "a.jpg")] });
    expect(one.ok && one.files.map((f) => [f.label, f.photoCaptureId])).toEqual(
      [["Photo", null]]
    );
    expect(
      check({
        photoCaptures: null,
        files: [fileFor(null, "a.jpg"), fileFor(null, "b.jpg")]
      })
    ).toEqual({ ok: false, refusal: "This step takes one photo" });
  });

  it("reads an older client's photo from the record value", () => {
    expect(submittedStepFiles([], `${prefix}old-photo.png`)).toEqual([
      { path: `${prefix}old-photo.png`, photoCaptureId: null }
    ]);
    expect(submittedStepFiles([fileFor("a")], `${prefix}old.png`)).toEqual([
      fileFor("a")
    ]);
    expect(submittedStepFiles([], "")).toEqual([]);
  });

  it("refuses a record value in place of required photos", () => {
    expect(
      check({
        photoCaptures: sixViews,
        files: submittedStepFiles([], `${prefix}old-photo.png`)
      })
    ).toEqual({ ok: false, refusal: "A photo is not part of this step" });
  });

  it("refuses a file outside the step's folder", () => {
    for (const path of [
      "co_other/job/op_1/step_1/a.jpg",
      `${prefix}../../../co_other/a.jpg`
    ]) {
      expect(
        check({ photoCaptures: null, files: [{ path, photoCaptureId: null }] })
      ).toEqual({ ok: false, refusal: "A photo is not part of this step" });
    }
  });

  it("takes no photos on a step that is not an Inspection", () => {
    expect(
      check({
        stepType: "Checkbox",
        photoCaptures: null,
        files: [fileFor(null, "a.jpg")]
      })
    ).toEqual({ ok: false, refusal: "This step takes no photos" });
    expect(
      check({ stepType: "Checkbox", photoCaptures: null, files: [] })
    ).toEqual({ ok: true, files: [] });
  });

  it("keeps a file the record already holds for the same view, wherever it is stored and whatever its type", () => {
    const older = { path: "co_1/job/op_1/report.pdf", photoCaptureId: null };
    expect(
      check({
        photoCaptures: null,
        files: [older],
        stored: new Map([[older.path, "application/pdf"]]),
        held: [older]
      })
    ).toEqual({
      ok: true,
      files: [
        {
          path: older.path,
          photoCaptureId: null,
          label: "Photo",
          fileName: "report.pdf",
          contentType: "application/pdf",
          sortOrder: 0
        }
      ]
    });
    // Held for no view of this step: it is checked like any upload.
    expect(
      check({
        photoCaptures: {
          items: [capture("a", "Front")],
          keepFullResolution: false
        },
        files: [{ path: older.path, photoCaptureId: "a" }],
        held: [older]
      })
    ).toEqual({ ok: false, refusal: "A photo is not part of this step" });
  });

  it("refuses two photos for one view", () => {
    expect(
      check({
        photoCaptures: sixViews,
        files: [fileFor("pc_1", "a.jpg"), fileFor("pc_1", "b.jpg")]
      })
    ).toEqual({ ok: false, refusal: "Take one photo for each view" });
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
    expect(stepPhotoCaptures("Checkbox", sixViews)).toBeNull();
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
    expect(isCurrentStepFile(sixViews, "pc_3")).toBe(true);
  });

  it("is history once the engineer removed its view", () => {
    expect(isCurrentStepFile(sixViews, "pc_removed")).toBe(false);
  });

  it("treats the single optional photo as history once the step lists views", () => {
    expect(isCurrentStepFile(sixViews, null)).toBe(false);
    expect(isCurrentStepFile(null, null)).toBe(true);
  });

  it("treats a view's photo as history once the step lists no views", () => {
    expect(isCurrentStepFile(null, "pc_1")).toBe(false);
  });
});
