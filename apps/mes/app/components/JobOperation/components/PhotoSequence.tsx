// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { getCompanyPrivateBucket } from "@carbon/files";
import { downscalePhoto, isHeic, MediaUploader } from "@carbon/files/media";
import {
  Badge,
  Button,
  cn,
  ImageZoomViewer,
  Spinner,
  toast
} from "@carbon/react";
import type { PhotoCapture } from "@carbon/utils/photo-captures";
import {
  PHOTO_MAX_DIMENSION,
  parsePhotoCaptures
} from "@carbon/utils/photo-captures";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ChangeEvent } from "react";
import { useRef, useState } from "react";
import { useDropzone } from "react-dropzone";
import {
  LuCamera,
  LuChevronLeft,
  LuChevronRight,
  LuImage,
  LuRefreshCw,
  LuTrash
} from "react-icons/lu";
import { useUser } from "#/hooks";
import { getPrivateUrl } from "#/utils/path";

export type PhotoSequenceFile = {
  path: string;
  fileName: string;
  contentType: string | null;
  photoCaptureId: string | null;
};

// One place a photo goes. A step with no photo captures has one optional slot
// with no id, which is today's single optional photo.
type Slot = Pick<PhotoCapture, "label" | "required" | "referenceImagePath"> & {
  id: string | null;
};

/**
 * The files a record already holds that still fit the step's photo captures,
 * in photo capture order. A file that no longer fits is left out, so the next
 * record drops it.
 */
export function photoSequenceFiles(
  photoCaptures: unknown,
  files: {
    path: string;
    fileName: string;
    contentType: string | null;
    photoCaptureId: string | null;
    sortOrder: number;
  }[]
): PhotoSequenceFile[] {
  const { items } = parsePhotoCaptures(photoCaptures);
  const sorted = [...files].sort((a, b) => a.sortOrder - b.sortOrder);
  const kept =
    items.length === 0
      ? sorted.filter((file) => file.photoCaptureId === null).slice(0, 1)
      : items.flatMap((item) => {
          const file = sorted.find((f) => f.photoCaptureId === item.id);
          return file ? [file] : [];
        });
  return kept.map(({ path, fileName, contentType, photoCaptureId }) => ({
    path,
    fileName,
    contentType,
    photoCaptureId
  }));
}

/** The labels of the required photos that have no file yet. */
export function missingRequiredPhotos(
  photoCaptures: unknown,
  files: PhotoSequenceFile[]
): string[] {
  return parsePhotoCaptures(photoCaptures)
    .items.filter(
      (item) =>
        item.required && !files.some((f) => f.photoCaptureId === item.id)
    )
    .map((item) => item.label);
}

// A function declaration, so Lingui folds `plural()` into the `t` message
// (see .claude/rules/i18n-lingui-system.md → Plurals).
export function usePhotoCountLabel() {
  const { t } = useLingui();
  return (count: number) =>
    t`${plural(count, { one: "# photo", other: "# photos" })}`;
}

type Props = {
  photoCaptures: unknown;
  value: PhotoSequenceFile[];
  onChange: (files: PhotoSequenceFile[]) => void;
  /** Stores the file and returns its path, or null when it failed. */
  uploadFile: (file: File) => Promise<{ path: string } | null>;
  onUploadingChange?: (uploading: boolean) => void;
  /** Locks the photos, for example while the record saves. */
  isDisabled?: boolean;
};

export function PhotoSequence({
  photoCaptures,
  value,
  onChange,
  uploadFile,
  onUploadingChange,
  isDisabled = false
}: Props) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const { items, keepFullResolution } = parsePhotoCaptures(photoCaptures);
  const isList = items.length > 0;
  const slots: Slot[] = isList
    ? items
    : [
        {
          id: null,
          label: t`Photo`,
          required: false,
          referenceImagePath: null
        }
      ];

  const [position, setPosition] = useState(0);
  const index = Math.min(position, slots.length - 1);
  const slot = slots[index];
  const [uploading, setUploading] = useState(false);
  const [zoom, setZoom] = useState<{ src: string; caption: string } | null>(
    null
  );
  // An upload finishes after other renders; it must add to the latest files.
  const valueRef = useRef(value);
  valueRef.current = value;
  const takeInputRef = useRef<HTMLInputElement>(null);
  const chooseInputRef = useRef<HTMLInputElement>(null);

  const fileFor = (s: Slot, files = value) =>
    files.find((f) => f.photoCaptureId === s.id) ?? null;

  const setUploadingState = (next: boolean) => {
    setUploading(next);
    onUploadingChange?.(next);
  };

  const addPhoto = async (picked: File | undefined) => {
    if (!picked || uploading || isDisabled || !slot) return;
    const target = slot;
    const targetIndex = index;
    setUploadingState(true);
    try {
      let file = picked;
      // HEIC is never stored.
      if (carbon && isHeic(file.name, file.type)) {
        const uploader = new MediaUploader(carbon, {
          bucket: getCompanyPrivateBucket(company.id),
          directory: `${company.id}/tmp`
        });
        try {
          const [converted] = await uploader.prepareForUpload([file]);
          if (converted) file = converted;
        } catch {
          toast.error(t`Failed to convert image`);
          return;
        }
      }
      if (!keepFullResolution) {
        file = await downscalePhoto(file, PHOTO_MAX_DIMENSION);
      }
      const uploaded = await uploadFile(file);
      if (!uploaded) return;

      const added: PhotoSequenceFile = {
        path: uploaded.path,
        fileName: file.name || uploaded.path.split("/").pop() || "photo.jpg",
        contentType: file.type || null,
        photoCaptureId: target.id
      };
      const order = (f: PhotoSequenceFile) =>
        slots.findIndex((s) => s.id === f.photoCaptureId);
      const next = [
        ...valueRef.current.filter((f) => f.photoCaptureId !== target.id),
        added
      ].sort((a, b) => order(a) - order(b));
      onChange(next);

      // Suggest the next photo still to take, after this one in list order,
      // unless the operator moved to another photo while this one uploaded.
      const candidate = Array.from(
        { length: slots.length - 1 },
        (_, step) => (targetIndex + step + 1) % slots.length
      ).find((i) => {
        const candidateSlot = slots[i];
        return candidateSlot && !fileFor(candidateSlot, next);
      });
      if (candidate !== undefined) {
        setPosition((current) =>
          current === targetIndex ? candidate : current
        );
      }
    } finally {
      setUploadingState(false);
    }
  };

  const removePhoto = () => {
    if (!slot) return;
    onChange(value.filter((f) => f.photoCaptureId !== slot.id));
  };

  const { getRootProps, isDragActive } = useDropzone({
    onDrop: (accepted) => addPhoto(accepted[0]),
    onDropRejected: () => toast.error(t`Drop one image file`),
    accept: { "image/*": [".heic", ".heif"] },
    multiple: false,
    noClick: true,
    noKeyboard: true,
    disabled: uploading || isDisabled
  });

  if (!slot) return null;

  const file = fileFor(slot);
  const referenceUrl = slot.referenceImagePath
    ? getPrivateUrl(slot.referenceImagePath)
    : null;
  const number = index + 1;
  const total = slots.length;
  const label = slot.label;
  const requiredTotal = items.filter((item) => item.required).length;
  const requiredDone = items.filter(
    (item) => item.required && fileFor(item)
  ).length;

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    // Cleared so picking the same file again still fires a change.
    event.target.value = "";
    void addPhoto(picked);
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <input
        ref={takeInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onInputChange}
      />
      <input
        ref={chooseInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onInputChange}
      />

      {isList && (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 flex-1 truncate text-base font-medium">
            {t`${number} of ${total} · ${label}`}
          </span>
          {slot.required && (
            <Badge variant="red" className="shrink-0">
              <Trans>Required</Trans>
            </Badge>
          )}
        </div>
      )}

      <div
        className={cn("grid min-w-0 gap-3", referenceUrl && "md:grid-cols-2")}
      >
        {referenceUrl && (
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              <Trans>Reference</Trans>
            </span>
            <button
              type="button"
              aria-label={t`Reference image: ${label}`}
              onClick={() =>
                setZoom({ src: referenceUrl, caption: t`Reference: ${label}` })
              }
              className="flex min-h-48 w-full min-w-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <img
                src={referenceUrl}
                alt=""
                className="block max-h-[40vh] w-full object-contain"
              />
            </button>
          </div>
        )}

        <div className="flex min-w-0 flex-col gap-1">
          {referenceUrl && (
            <span className="text-xs text-muted-foreground">
              <Trans>Your photo</Trans>
            </span>
          )}
          <div
            {...getRootProps()}
            className={cn(
              "flex min-h-48 w-full min-w-0 flex-col items-center justify-center gap-3 rounded-lg border bg-muted/40 p-3",
              isDragActive && "border-primary bg-primary/10"
            )}
          >
            {uploading ? (
              <div
                role="status"
                className="flex flex-col items-center gap-2 text-sm text-muted-foreground"
              >
                <Spinner size={24} aria-hidden />
                <Trans>Uploading photo</Trans>
              </div>
            ) : file ? (
              <>
                <button
                  type="button"
                  aria-label={t`Open photo: ${label}`}
                  onClick={() =>
                    setZoom({ src: getPrivateUrl(file.path), caption: label })
                  }
                  className="w-full min-w-0 overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <img
                    src={getPrivateUrl(file.path)}
                    alt=""
                    className="block max-h-[40vh] w-full object-contain"
                  />
                </button>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    variant="secondary"
                    size="lg"
                    leftIcon={<LuRefreshCw />}
                    onClick={() => takeInputRef.current?.click()}
                    isDisabled={isDisabled}
                  >
                    <Trans>Retake</Trans>
                  </Button>
                  <Button
                    variant="secondary"
                    size="lg"
                    leftIcon={<LuTrash />}
                    onClick={removePhoto}
                    isDisabled={isDisabled}
                  >
                    <Trans>Remove</Trans>
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    size="lg"
                    leftIcon={<LuCamera />}
                    onClick={() => takeInputRef.current?.click()}
                    isDisabled={isDisabled}
                  >
                    <Trans>Take photo</Trans>
                  </Button>
                  <Button
                    variant="secondary"
                    size="lg"
                    leftIcon={<LuImage />}
                    onClick={() => chooseInputRef.current?.click()}
                    isDisabled={isDisabled}
                  >
                    <Trans>Choose file</Trans>
                  </Button>
                </div>
                <p className="hidden text-xs text-muted-foreground md:block">
                  <Trans>or drop a photo here</Trans>
                </p>
              </>
            )}
          </div>
        </div>
      </div>

      {isList && (
        <>
          {requiredTotal > 0 && (
            <p className="text-sm text-muted-foreground tabular-nums">
              {t`${requiredDone} of ${requiredTotal} required photos`}
            </p>
          )}
          <div className="flex gap-2 overflow-x-auto p-1">
            {slots.map((s, i) => {
              const tileFile = fileFor(s);
              const tileNumber = i + 1;
              const tileLabel = s.label;
              // The red outline alone is colour: say the state too.
              const tileState = tileFile
                ? t`taken`
                : s.required
                  ? t`required, not taken`
                  : t`optional, not taken`;
              return (
                <button
                  key={s.id ?? i}
                  type="button"
                  aria-label={t`Photo ${tileNumber}: ${tileLabel}, ${tileState}`}
                  aria-current={i === index ? "step" : undefined}
                  onClick={() => setPosition(i)}
                  className={cn(
                    "flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/40 text-sm font-medium tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    s.required && !tileFile && "border-red-500",
                    i === index &&
                      "ring-2 ring-primary ring-offset-2 ring-offset-background"
                  )}
                >
                  {tileFile ? (
                    <img
                      src={getPrivateUrl(tileFile.path)}
                      alt=""
                      className="size-full object-cover"
                    />
                  ) : (
                    tileNumber
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex justify-between gap-2">
            <Button
              variant="secondary"
              size="lg"
              leftIcon={<LuChevronLeft />}
              isDisabled={index === 0}
              onClick={() => setPosition(index - 1)}
            >
              <Trans>Previous</Trans>
            </Button>
            <Button
              variant="secondary"
              size="lg"
              rightIcon={<LuChevronRight />}
              isDisabled={index === slots.length - 1}
              onClick={() => setPosition(index + 1)}
            >
              <Trans>Next</Trans>
            </Button>
          </div>
        </>
      )}

      <ImageZoomViewer
        open={zoom !== null}
        src={zoom?.src ?? null}
        caption={zoom?.caption}
        alt={zoom?.caption}
        onClose={() => setZoom(null)}
      />
    </div>
  );
}

/**
 * Photos of views the engineer removed after they were taken. They stay with
 * the record as history: shown here read-only, never replaced by a re-record.
 */
export function EarlierPhotos({
  files
}: {
  files: { id: string; path: string; label: string }[];
}) {
  const { t } = useLingui();
  const [zoom, setZoom] = useState<{ src: string; caption: string } | null>(
    null
  );
  if (files.length === 0) return null;
  return (
    <div className="flex w-full flex-col gap-2">
      <p className="text-sm font-medium">
        <Trans>Earlier photos</Trans>
      </p>
      <p className="text-xs text-muted-foreground">
        <Trans>
          Their views were removed from this step. They stay with the record.
        </Trans>
      </p>
      <ul className="flex flex-wrap gap-2">
        {files.map((file) => (
          <li key={file.id} className="flex w-16 flex-col items-center gap-1">
            <button
              type="button"
              aria-label={t`Open photo: ${file.label}`}
              onClick={() =>
                setZoom({ src: getPrivateUrl(file.path), caption: file.label })
              }
              className="size-16 overflow-hidden rounded-md border bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <img
                src={getPrivateUrl(file.path)}
                alt=""
                loading="lazy"
                className="size-full object-cover"
              />
            </button>
            <span className="w-full truncate text-center text-xs text-muted-foreground">
              {file.label}
            </span>
          </li>
        ))}
      </ul>
      <ImageZoomViewer
        open={zoom !== null}
        src={zoom?.src ?? null}
        caption={zoom?.caption}
        onClose={() => setZoom(null)}
      />
    </div>
  );
}
