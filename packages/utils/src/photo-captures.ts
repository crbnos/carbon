// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { z } from "zod";

/**
 * The named photos an Inspection step asks for, stored as JSON on the step.
 * The ERP validates the setup with `photoCapturesSchema`; the MES record paths
 * decide what to store with `checkStepFiles`, so both apply the same rules.
 */
export type PhotoCapture = {
  id: string;
  label: string;
  required: boolean;
  referenceImagePath: string | null;
};

export type PhotoCaptures = {
  items: PhotoCapture[];
  keepFullResolution: boolean;
};

// Keeps the numbered strip on one row of a tablet.
export const MAX_PHOTO_CAPTURES = 10;
export const PHOTO_MAX_DIMENSION = 3000;

export const photoCaptureSchema = z.object({
  id: z.string().refine((id) => id.trim() !== ""),
  label: z.string().trim().min(1),
  required: z.boolean(),
  referenceImagePath: z.string().nullable().default(null)
});

/** The schema's messages, so a form can show each one translated. */
export const PHOTO_CAPTURES_ERRORS = {
  tooMany: `A step can have at most ${MAX_PHOTO_CAPTURES} photos`,
  duplicateLabel: "Each photo needs a different label",
  duplicateId: "Each photo needs a different id"
} as const;

export const photoCapturesSchema = z
  .object({
    items: z.array(photoCaptureSchema),
    keepFullResolution: z.boolean().default(false)
  })
  .superRefine(({ items }, ctx) => {
    if (items.length > MAX_PHOTO_CAPTURES) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: PHOTO_CAPTURES_ERRORS.tooMany
      });
    }
    const labels = items.map((item) => item.label.trim().toLowerCase());
    if (new Set(labels).size !== labels.length) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: PHOTO_CAPTURES_ERRORS.duplicateLabel
      });
    }
    const ids = items.map((item) => item.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: PHOTO_CAPTURES_ERRORS.duplicateId
      });
    }
  });

const NO_PHOTO_CAPTURES: PhotoCaptures = {
  items: [],
  keepFullResolution: false
};

/** Reads the stored JSON. A bad item is dropped rather than hiding the rest. */
export function parsePhotoCaptures(value: unknown): PhotoCaptures {
  if (typeof value !== "object" || value === null) return NO_PHOTO_CAPTURES;
  const { items, keepFullResolution } = value as Record<string, unknown>;
  if (!Array.isArray(items)) return NO_PHOTO_CAPTURES;
  return {
    items: items.flatMap((item) => {
      const parsed = photoCaptureSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
    keepFullResolution: keepFullResolution === true
  };
}

/**
 * What a step save writes to `photoCaptures`. `undefined` means "leave the
 * stored value": a caller that did not send the list (an API update of the
 * name) must not wipe it, so the save omits the key. Only an Inspection step
 * keeps a list, and an empty list with no setting is stored as null.
 */
export function stepPhotoCaptures(
  type: string | null | undefined,
  value: PhotoCaptures | null | undefined
): PhotoCaptures | null | undefined {
  if (type != null && type !== "Inspection") return null;
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value.items.length === 0 && !value.keepFullResolution) return null;
  return value;
}

/** `stepPhotoCaptures` as a spread for a step insert or update. */
export function photoCapturesColumn(
  type: string | null | undefined,
  value: PhotoCaptures | null | undefined
): { photoCaptures?: PhotoCaptures | null } {
  const photoCaptures = stepPhotoCaptures(type, value);
  return photoCaptures === undefined ? {} : { photoCaptures };
}

/**
 * Whether a step file answers one of the step's current photo captures, or is
 * the single photo of a step with none. A file whose view the engineer has
 * since removed is history: a re-record keeps it, and only undo deletes it.
 */
export function isCurrentStepFile(
  photoCaptures: unknown,
  photoCaptureId: string | null
): boolean {
  const { items } = parsePhotoCaptures(photoCaptures);
  return items.length === 0
    ? photoCaptureId === null
    : items.some((item) => item.id === photoCaptureId);
}

export function hasRequiredPhoto(value: unknown): boolean {
  return parsePhotoCaptures(value).items.some((item) => item.required);
}

export type StepFileInput = {
  path: string;
  fileName: string;
  contentType?: string | null;
  photoCaptureId?: string | null;
};

export type StepFileToStore = StepFileInput & {
  photoCaptureId: string | null;
  label: string;
  sortOrder: number;
};

const NOT_PART_OF_STEP = "A photo is not part of this step";

function isUnderPrefix(path: string, pathPrefix: string): boolean {
  // `..` would climb out of the prefix while still starting with it.
  return (
    path.startsWith(pathPrefix) &&
    !path.split("/").some((segment) => segment === "..")
  );
}

/**
 * Which files a step record stores, or why it is refused. The caller checks
 * the files' storage paths are its own with `pathPrefix`
 * (`${companyId}/job/${operationId}/${stepId}/`).
 */
export function checkStepFiles(args: {
  stepType: string;
  photoCaptures: unknown;
  files: StepFileInput[];
  legacyValue?: string | null;
  pathPrefix: string;
}): { ok: true; files: StepFileToStore[] } | { ok: false; refusal: string } {
  const { stepType, photoCaptures, legacyValue, pathPrefix } = args;

  if (stepType !== "Inspection") {
    if (args.files.length > 0) {
      return { ok: false, refusal: "This step takes no photos" };
    }
    return { ok: true, files: [] };
  }

  // Older clients send the one photo's path as the record's value.
  let files = args.files;
  if (files.length === 0 && legacyValue && legacyValue.trim() !== "") {
    files = [
      {
        path: legacyValue,
        fileName: legacyValue.split("/").pop() ?? legacyValue,
        photoCaptureId: null
      }
    ];
  }

  if (files.some((file) => !isUnderPrefix(file.path, pathPrefix))) {
    return { ok: false, refusal: NOT_PART_OF_STEP };
  }

  const { items } = parsePhotoCaptures(photoCaptures);

  if (items.length === 0) {
    if (files.length > 1) {
      return { ok: false, refusal: "This step takes one photo" };
    }
    if (files.some((file) => file.photoCaptureId)) {
      return { ok: false, refusal: NOT_PART_OF_STEP };
    }
    return {
      ok: true,
      files: files.map((file) => ({
        ...file,
        photoCaptureId: null,
        label: "Photo",
        sortOrder: 0
      }))
    };
  }

  const ids = new Set(items.map((item) => item.id));
  const taken = new Set<string>();
  for (const file of files) {
    if (!file.photoCaptureId || !ids.has(file.photoCaptureId)) {
      return { ok: false, refusal: NOT_PART_OF_STEP };
    }
    if (taken.has(file.photoCaptureId)) {
      return { ok: false, refusal: "Take one photo for each view" };
    }
    taken.add(file.photoCaptureId);
  }

  const missing = items
    .filter((item) => item.required && !taken.has(item.id))
    .map((item) => item.label);
  if (missing.length > 0) {
    return { ok: false, refusal: `Take a photo for: ${missing.join(", ")}` };
  }

  const fileById = new Map(files.map((file) => [file.photoCaptureId, file]));
  return {
    ok: true,
    files: items
      .flatMap((item) => {
        const file = fileById.get(item.id);
        return file
          ? [{ ...file, photoCaptureId: item.id, label: item.label }]
          : [];
      })
      .map((file, sortOrder) => ({ ...file, sortOrder }))
  };
}
