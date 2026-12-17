// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { StoredObject } from "@carbon/database/storage-objects";
import { z } from "zod";

type ProcedureStepType = Database["public"]["Enums"]["procedureStepType"];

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

/** Keeps the numbered strip on one row of a tablet. */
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
  type: ProcedureStepType | null | undefined,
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
  type: ProcedureStepType | null | undefined,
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

/** A photo the client says it uploaded. Everything else is the server's. */
export type StepFileInput = { path: string; photoCaptureId?: string | null };

export type StepFileToStore = {
  path: string;
  photoCaptureId: string | null;
  label: string;
  fileName: string;
  contentType: string;
  sortOrder: number;
};

/**
 * The photos a record request names. An older client sends the one photo's
 * path as the record's value.
 */
export function submittedStepFiles(
  files: StepFileInput[],
  legacyValue?: string | null
): StepFileInput[] {
  if (files.length > 0 || !legacyValue || legacyValue.trim() === "") {
    return files;
  }
  return [{ path: legacyValue, photoCaptureId: null }];
}

const NOT_PART_OF_STEP = "A photo is not part of this step";

function isUnderPrefix(path: string, pathPrefix: string): boolean {
  // `..` would climb out of the prefix while still starting with it.
  return (
    path.startsWith(pathPrefix) &&
    !path.split("/").some((segment) => segment === "..")
  );
}

/**
 * Which files a step record stores, or why it is refused. `stored` is what
 * storage holds for the submitted paths (`findStoredObjects`): a photo counts
 * only if its object exists and is an image, whatever the client claims.
 * `pathPrefix` is the step's own folder
 * (`${companyId}/job/${operationId}/${stepId}/`). `held` is what the record
 * already stores: a file it holds for the same view is kept as it is, so an
 * older upload outside the folder, or one that is not an image, does not
 * block a re-record.
 */
export function checkStepFiles(args: {
  stepType: ProcedureStepType;
  photoCaptures: unknown;
  files: StepFileInput[];
  stored: ReadonlyMap<string, StoredObject>;
  held?: readonly { path: string; photoCaptureId: string | null }[];
  pathPrefix: string;
}): { ok: true; files: StepFileToStore[] } | { ok: false; refusal: string } {
  const {
    stepType,
    photoCaptures,
    files,
    stored,
    held = [],
    pathPrefix
  } = args;
  const refuse = (refusal: string) => ({ ok: false as const, refusal });

  if (stepType !== "Inspection") {
    return files.length > 0
      ? refuse("This step takes no photos")
      : { ok: true, files: [] };
  }

  const { items } = parsePhotoCaptures(photoCaptures);
  // A step with no photo captures has one optional, unnamed photo.
  const slots: { id: string | null; label: string; required: boolean }[] =
    items.length > 0 ? items : [{ id: null, label: "Photo", required: false }];

  const bySlot = new Map<string | null, StepFileInput>();
  for (const file of files) {
    const id = file.photoCaptureId || null;
    const isHeld = held.some(
      (h) => h.path === file.path && (h.photoCaptureId || null) === id
    );
    if (
      (!isHeld && !isUnderPrefix(file.path, pathPrefix)) ||
      !slots.some((slot) => slot.id === id)
    ) {
      return refuse(NOT_PART_OF_STEP);
    }
    if (bySlot.has(id)) {
      return refuse(
        items.length > 0
          ? "Take one photo for each view"
          : "This step takes one photo"
      );
    }
    if (!isHeld) {
      const object = stored.get(file.path);
      if (object === undefined) return refuse("A photo was not uploaded");
      if (!object.contentType?.startsWith("image/")) {
        return refuse("A photo is not an image");
      }
    }
    bySlot.set(id, file);
  }

  const missing = slots
    .filter((slot) => slot.required && !bySlot.has(slot.id))
    .map((slot) => slot.label);
  if (missing.length > 0) {
    return refuse(`Take a photo for: ${missing.join(", ")}`);
  }

  return {
    ok: true,
    files: slots
      .flatMap((slot) => {
        const file = bySlot.get(slot.id);
        return file
          ? [
              {
                path: file.path,
                photoCaptureId: slot.id,
                label: slot.label,
                fileName: file.path.split("/").pop() ?? file.path,
                contentType: stored.get(file.path)?.contentType ?? ""
              }
            ]
          : [];
      })
      .map((file, sortOrder) => ({ ...file, sortOrder }))
  };
}
