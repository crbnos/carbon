// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { getCompanyPrivateBucket } from "@carbon/files";
import { downscalePhoto, isHeic, MediaUploader } from "@carbon/files/media";
import { Button, cn, ImageZoomViewer, Spinner, toast } from "@carbon/react";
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
  LuCheck,
  LuCircleCheck,
  LuImage,
  LuRefreshCw,
  LuTrash
} from "react-icons/lu";
import { useUser } from "#/hooks";
import { takePhotoMode } from "#/utils/camera";
import { getPrivateUrl } from "#/utils/path";
import { CameraCapture } from "./CameraCapture";

export type PhotoSequenceFile = {
  path: string;
  photoCaptureId: string | null;
};

// One place a photo goes. A step with no photo captures has one optional slot
// with no id, which is today's single optional photo.
type Slot = Pick<PhotoCapture, "label" | "required" | "referenceImagePath"> & {
  id: string | null;
};

/**
 * The files a record already holds that still fit the step's photo captures,
 * in photo capture order. A file whose view was removed is left out: it is
 * history (`EarlierPhotos`), and a re-record leaves it alone.
 */
export function photoSequenceFiles(
  photoCaptures: unknown,
  files: { path: string; photoCaptureId: string | null; sortOrder: number }[]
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
  return kept.map(({ path, photoCaptureId }) => ({ path, photoCaptureId }));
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

/**
 * A function declaration, so Lingui folds `plural()` into the `t` message
 * (see .claude/rules/i18n-lingui-system.md → Plurals).
 */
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

type Zoom = { src: string; caption: string };

/**
 * The operator's shot list for an Inspection step. A list of views shows the
 * views beside the stage (a rail on a tablet, chips on a phone); the stage
 * puts the reference and the operator's photo side by side in equal frames,
 * so the shot is matched by eye. A step with no views is one optional photo.
 */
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
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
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

  const takePhoto = () => {
    if (takePhotoMode(navigator) === "webcam") setCameraOpen(true);
    else takeInputRef.current?.click();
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
  const photoUrl = file ? getPrivateUrl(file.path) : null;
  const referenceUrl = slot.referenceImagePath
    ? getPrivateUrl(slot.referenceImagePath)
    : null;
  const number = index + 1;
  const label = slot.label;

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    // Cleared so picking the same file again still fires a change.
    event.target.value = "";
    void addPhoto(picked);
  };

  const stage = (
    <div className="flex min-w-0 flex-col gap-3">
      {/* Same height as the photo list's header, so the two columns start
          on one line. */}
      <div className="flex h-7 min-w-0 items-center justify-between gap-3">
        <h3 className="min-w-0 flex-1 truncate text-base font-medium">
          {isList ? (
            <>
              <span className="tabular-nums text-muted-foreground">
                {number}
              </span>
              <span className="text-muted-foreground"> · </span>
              {label}
            </>
          ) : (
            <Trans>Photo (optional)</Trans>
          )}
        </h3>
        {isList && <ShotState slot={slot} taken={!!file} />}
      </div>

      <div
        className={cn("grid min-w-0 gap-3", referenceUrl && "md:grid-cols-2")}
      >
        {referenceUrl && (
          <div className="hidden min-w-0 flex-col gap-1.5 md:flex">
            <span className="text-xs text-muted-foreground">
              <Trans>Reference</Trans>
            </span>
            <button
              type="button"
              aria-label={t`Reference image: ${label}`}
              onClick={() =>
                setZoom({ src: referenceUrl, caption: t`Reference: ${label}` })
              }
              className={cn(FRAME, "cursor-zoom-in")}
            >
              <img
                src={referenceUrl}
                alt=""
                className="size-full object-contain"
              />
            </button>
          </div>
        )}

        <div className="flex min-w-0 flex-col gap-1.5">
          {referenceUrl && (
            <span className="hidden text-xs text-muted-foreground md:block">
              <Trans>Your photo</Trans>
            </span>
          )}
          <div
            {...getRootProps()}
            className={cn(
              FRAME,
              // One optional photo is not the step's main job: until it is
              // taken, a short strip leaves the room to Pass or Fail.
              !isList && !file && !uploading && "aspect-auto h-32",
              isDragActive &&
                "ring-2 ring-primary ring-offset-2 ring-offset-background"
            )}
          >
            {photoUrl ? (
              <button
                type="button"
                aria-label={t`Open photo: ${label}`}
                onClick={() => setZoom({ src: photoUrl, caption: label })}
                className="size-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <img
                  src={photoUrl}
                  alt=""
                  className="size-full object-contain"
                />
              </button>
            ) : (
              <>
                {/* The shot to match, faint behind the camera buttons. */}
                {referenceUrl && (
                  <img
                    src={referenceUrl}
                    alt=""
                    aria-hidden
                    className="pointer-events-none absolute inset-0 hidden size-full object-contain opacity-15 md:block"
                  />
                )}
                <div className="relative flex flex-col items-center gap-3 p-4">
                  {isList && !referenceUrl && (
                    <LuCamera
                      className="size-8 text-muted-foreground"
                      aria-hidden
                    />
                  )}
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button
                      size="lg"
                      leftIcon={<LuCamera />}
                      onClick={takePhoto}
                      isDisabled={isDisabled || uploading}
                    >
                      <Trans>Take photo</Trans>
                    </Button>
                    <Button
                      variant="secondary"
                      size="lg"
                      leftIcon={<LuImage />}
                      onClick={() => chooseInputRef.current?.click()}
                      isDisabled={isDisabled || uploading}
                    >
                      <Trans>Choose file</Trans>
                    </Button>
                  </div>
                  <p className="hidden text-xs text-muted-foreground lg:block">
                    <Trans>or drop a photo here</Trans>
                  </p>
                </div>
              </>
            )}

            {/* On the photo, not below it: the window keeps one height on
                every view, so Result and Record never move under a finger. */}
            {file && !uploading && (
              <div className="absolute bottom-2 right-2 flex gap-2">
                <Button
                  variant="secondary"
                  size="lg"
                  leftIcon={<LuRefreshCw />}
                  onClick={takePhoto}
                  isDisabled={isDisabled}
                  className="bg-background/90 shadow-sm backdrop-blur-sm"
                >
                  <Trans>Retake</Trans>
                </Button>
                <Button
                  variant="secondary"
                  size="lg"
                  leftIcon={<LuTrash />}
                  onClick={removePhoto}
                  isDisabled={isDisabled}
                  className="bg-background/90 shadow-sm backdrop-blur-sm"
                >
                  <Trans>Remove</Trans>
                </Button>
              </div>
            )}

            {uploading && (
              <div
                role="status"
                className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/80 text-sm text-muted-foreground"
              >
                <Spinner size={24} aria-hidden />
                <Trans>Uploading photo</Trans>
              </div>
            )}

            {/* A phone has no room beside the photo: the reference is an
                inset in its corner, a tap away from full size. */}
            {referenceUrl && (
              <button
                type="button"
                aria-label={t`Reference image: ${label}`}
                onClick={() =>
                  setZoom({
                    src: referenceUrl,
                    caption: t`Reference: ${label}`
                  })
                }
                className="absolute right-2 top-2 aspect-[4/3] w-24 overflow-hidden rounded-md border-2 border-background bg-muted shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
              >
                <img
                  src={referenceUrl}
                  alt=""
                  className="size-full object-cover"
                />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="w-full min-w-0">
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

      {isList ? (
        <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)]">
          <ShotList
            slots={slots}
            index={index}
            fileFor={fileFor}
            onSelect={setPosition}
          />
          {stage}
        </div>
      ) : (
        stage
      )}

      {cameraOpen && (
        <CameraCapture
          title={isList ? t`Photo ${number}: ${label}` : t`Take photo`}
          onCapture={(photo) => {
            setCameraOpen(false);
            void addPhoto(photo);
          }}
          onChooseFile={() => {
            setCameraOpen(false);
            chooseInputRef.current?.click();
          }}
          onClose={() => setCameraOpen(false)}
        />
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

// Reference and photo share one frame, so the two shots compare at a glance.
// The height cap keeps a wide phone's frame, and the photo's Retake and
// Remove, above the result band.
const FRAME =
  "relative flex aspect-[4/3] max-h-[45dvh] w-full min-w-0 items-center justify-center overflow-hidden rounded-lg bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Taken, Required (only while missing) or Optional. Never colour alone. */
function ShotState({
  slot,
  taken,
  compact = false
}: {
  slot: Slot;
  taken: boolean;
  compact?: boolean;
}) {
  const text = compact ? "text-xs" : "text-sm";
  if (taken) {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400",
          text
        )}
      >
        <LuCircleCheck className="size-4" aria-hidden />
        <Trans>Taken</Trans>
      </span>
    );
  }
  if (slot.required) {
    return (
      <span
        className={cn(
          "shrink-0 font-medium text-red-600 dark:text-red-400",
          text
        )}
      >
        <Trans>Required</Trans>
      </span>
    );
  }
  return (
    <span className={cn("shrink-0 text-muted-foreground", text)}>
      <Trans>Optional</Trans>
    </span>
  );
}

/**
 * Every view of the step, named. A rail on a tablet, a row of chips on a
 * phone. Each item shows the photo once it is taken, else the reference.
 */
function ShotList({
  slots,
  index,
  fileFor,
  onSelect
}: {
  slots: Slot[];
  index: number;
  fileFor: (slot: Slot) => PhotoSequenceFile | null;
  onSelect: (index: number) => void;
}) {
  const { t } = useLingui();
  const done = slots.filter((s) => fileFor(s)).length;
  const total = slots.length;

  return (
    <nav aria-label={t`Photos`} className="flex min-w-0 flex-col gap-3">
      <div className="flex h-7 items-center justify-between gap-2 px-1">
        <span className="text-xs font-medium text-muted-foreground">
          <Trans>Photos</Trans>
        </span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {t`${done} of ${total}`}
        </span>
      </div>
      <ol className="flex gap-2 overflow-x-auto p-0.5 md:flex-col md:gap-1 md:overflow-visible md:p-0">
        {slots.map((s, i) => {
          const tileFile = fileFor(s);
          const taken = !!tileFile;
          const thumb = tileFile
            ? getPrivateUrl(tileFile.path)
            : s.referenceImagePath
              ? getPrivateUrl(s.referenceImagePath)
              : null;
          const tileNumber = i + 1;
          const tileLabel = s.label;
          const tileState = taken
            ? t`taken`
            : s.required
              ? t`required, not taken`
              : t`optional, not taken`;
          const current = i === index;
          return (
            <li key={s.id ?? i} className="shrink-0 md:shrink">
              <button
                type="button"
                aria-label={t`Photo ${tileNumber}: ${tileLabel}, ${tileState}`}
                aria-current={current ? "step" : undefined}
                onClick={() => onSelect(i)}
                className={cn(
                  "group flex items-center gap-3 rounded-lg text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  // Phone: a 56px chip. Tablet: a full-width row.
                  "relative size-14 justify-center border md:size-auto md:w-full md:justify-start md:border-0 md:p-1.5",
                  current
                    ? "border-primary bg-accent ring-2 ring-primary md:ring-0"
                    : "hover:bg-accent/60"
                )}
              >
                <span className="relative flex size-full shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-sm font-medium tabular-nums text-muted-foreground md:size-12 md:rounded-md">
                  {thumb ? (
                    <img
                      src={thumb}
                      alt=""
                      loading="lazy"
                      className={cn(
                        "size-full object-cover",
                        !taken && "opacity-40 grayscale"
                      )}
                    />
                  ) : (
                    tileNumber
                  )}
                </span>
                {/* Phone chips name nothing: the state is a corner mark. */}
                <span
                  aria-hidden
                  className={cn(
                    "absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full border-2 border-background md:hidden",
                    taken
                      ? "bg-emerald-500 text-white"
                      : s.required
                        ? "bg-red-500"
                        : "hidden"
                  )}
                >
                  {taken && <LuCheck className="size-3" />}
                </span>
                <span className="hidden min-w-0 flex-1 flex-col md:flex">
                  <span className="line-clamp-2 text-sm font-medium leading-snug">
                    <span className="tabular-nums text-muted-foreground">
                      {tileNumber}
                    </span>{" "}
                    {tileLabel}
                  </span>
                  <ShotState slot={s} taken={taken} compact />
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * Photos of views the engineer removed after they were taken. They stay with
 * the record as history: shown here read-only, never replaced by a re-record.
 */
export function EarlierPhotos({ files }: { files: RecordedPhoto[] }) {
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
      <PhotoThumbnails files={files} />
    </div>
  );
}

type RecordedPhoto = { id: string; path: string; label: string };

/** Recorded photos, read-only: each opens full size. */
export function PhotoThumbnails({ files }: { files: RecordedPhoto[] }) {
  const { t } = useLingui();
  const [zoom, setZoom] = useState<{ src: string; caption: string } | null>(
    null
  );
  return (
    <>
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
    </>
  );
}
