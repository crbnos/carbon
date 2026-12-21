// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { getCompanyPrivateBucket, storage } from "@carbon/files";
import { convertHeicToJpeg, downscalePhoto, isHeic } from "@carbon/files/media";
import { Hidden, useFormContext, useFormStateContext } from "@carbon/form";
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  ImageZoomViewer,
  Input,
  Label,
  Spinner,
  Switch,
  toast,
  toastError,
  VStack
} from "@carbon/react";
import type {
  PhotoCapture,
  PhotoCaptures as PhotoCapturesValue
} from "@carbon/utils/photo-captures";
import {
  MAX_PHOTO_CAPTURES,
  PHOTO_CAPTURES_ERRORS,
  PHOTO_MAX_DIMENSION,
  parsePhotoCaptures,
  photoCapturesSchema
} from "@carbon/utils/photo-captures";
import { Trans, useLingui } from "@lingui/react/macro";
import type { DragControls } from "motion/react";
import { Reorder, useDragControls } from "motion/react";
import { nanoid } from "nanoid";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import {
  LuCirclePlus,
  LuGripVertical,
  LuImageOff,
  LuImagePlus,
  LuMaximize2,
  LuRefreshCw,
  LuX
} from "react-icons/lu";
import { getPrivateUrl } from "~/utils/path";
import { useCommit } from "./useCommit";

type PhotoCapturesProps = {
  name: string;
  defaultValue: unknown;
  companyId: string;
  isDisabled?: boolean;
  /**
   * Commits each change instead of posting a hidden input: an add, remove,
   * reorder, switch or upload at once, a label when it loses focus. `null`
   * is no photos and no setting, as a step stores it. The component still
   * reads `defaultValue` once, so remount it to show a value set elsewhere
   * (an undo). It must still sit in a ValidatedForm, whose state it reads.
   */
  onChange?: (value: PhotoCapturesValue | null) => void;
};

const stored = (value: PhotoCapturesValue): PhotoCapturesValue | null =>
  value.items.length === 0 && !value.keepFullResolution ? null : value;

/**
 * The named photos an Inspection step asks the operator for. The whole setup
 * posts as one JSON value — always, even with no rows, because an absent value
 * means "leave the stored list". Never deletes a storage object: a reference
 * image may still be used by a copy of this step.
 */
export function PhotoCaptures({
  name,
  defaultValue,
  companyId,
  isDisabled: isDisabledProp = false,
  onChange
}: PhotoCapturesProps) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { fieldErrors, clearError } = useFormContext();
  const formState = useFormStateContext();
  const isDisabled =
    isDisabledProp || !!formState.isDisabled || !!formState.isReadOnly;

  const [initial] = useState(() => parsePhotoCaptures(defaultValue));
  const [items, setItems] = useState<PhotoCapture[]>(initial.items);
  const [keepFullResolution, setKeepFullResolution] = useState(
    initial.keepFullResolution
  );
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [blurredIds, setBlurredIds] = useState<Set<string>>(() => new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetId = useRef<string | null>(null);
  const isControlled = onChange !== undefined;
  const { commit, commitAfterRender } = useCommit(
    stored({ items, keepFullResolution }),
    onChange
  );

  // Uncontrolled, the server's errors; controlled, nothing posts, so the
  // schema's own, and a label's only once the user has left it.
  const errors = isControlled
    ? schemaErrors(name, { items, keepFullResolution }, blurredIds)
    : fieldErrors;
  const ownErrorKeys = isControlled
    ? []
    : Object.keys(fieldErrors).filter(
        (key) => key.startsWith(`${name}.`) || key.startsWith(`${name}[`)
      );
  const listError = errors[`${name}.items`];
  const listErrorText = (message: string) => {
    switch (message) {
      case PHOTO_CAPTURES_ERRORS.tooMany:
        return t`A step can have at most ${MAX_PHOTO_CAPTURES} photos`;
      case PHOTO_CAPTURES_ERRORS.duplicateLabel:
        return t`Each photo needs a different label`;
      case PHOTO_CAPTURES_ERRORS.duplicateId:
        return t`Each photo needs a different id`;
      default:
        return message;
    }
  };
  const labelError = (index: number) => errors[`${name}.items[${index}].label`];

  // A typed label commits on blur; every other change commits at once.
  const update = (
    next: (prev: PhotoCapture[]) => PhotoCapture[],
    { typed = false }: { typed?: boolean } = {}
  ) => {
    if (ownErrorKeys.length > 0) clearError(...ownErrorKeys);
    setItems(next);
    if (!typed) commitAfterRender();
  };

  const updateItem = (
    id: string,
    patch: Partial<PhotoCapture>,
    options?: { typed?: boolean }
  ) =>
    update(
      (prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...patch } : item)),
      options
    );

  const onAdd = () =>
    update((prev) =>
      prev.length >= MAX_PHOTO_CAPTURES
        ? prev
        : [
            ...prev,
            {
              id: nanoid(),
              label: "",
              required: true,
              referenceImagePath: null
            }
          ]
    );

  const onReorder = (ids: string[]) =>
    update((prev) =>
      ids.flatMap((id) => prev.filter((item) => item.id === id))
    );

  const onChooseImage = (id: string) => {
    uploadTargetId.current = id;
    fileInputRef.current?.click();
  };

  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const id = uploadTargetId.current;
    uploadTargetId.current = null;
    if (!file || !id || !carbon) return;
    setUploadingId(id);
    try {
      const converted = isHeic(file.name, file.type)
        ? await convertHeicToJpeg(carbon, {
            bucket: getCompanyPrivateBucket(companyId),
            directory: `${companyId}/tmp`,
            file
          })
        : file;
      // Every record of the step loads it on a shop-floor tablet: store it at
      // the size an operator's photo is, not a phone camera's full size.
      const upload = await downscalePhoto(converted, PHOTO_MAX_DIMENSION);
      const ext = upload.name.split(".").pop();
      const fileName = `${companyId}/parts/${nanoid()}.${ext}`;
      const result = await storage(carbon)
        .company(companyId)
        .upload(fileName, upload);
      if (result.error || !result.data) {
        toastError(t`Failed to upload image`, result.error);
        return;
      }
      updateItem(id, { referenceImagePath: result.data.path });
    } catch {
      toast.error(t`Failed to convert image`);
    } finally {
      setUploadingId(null);
    }
  };

  const viewing = items.find((item) => item.id === viewingId);
  const atMax = items.length >= MAX_PHOTO_CAPTURES;

  return (
    <VStack
      spacing={2}
      className={isControlled ? "w-full" : "w-full border-t pt-4"}
    >
      {!isControlled && (
        <Hidden
          name={name}
          value={JSON.stringify({ items, keepFullResolution })}
        />
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={onFileChange}
      />
      <VStack spacing={1} className="w-full">
        {!isControlled && (
          <Label className="text-xs text-muted-foreground">
            <Trans>Photos</Trans>
          </Label>
        )}
        <p className="text-xs text-muted-foreground text-pretty">
          {items.length === 0
            ? t`With no photos listed, the operator can attach one optional photo.`
            : t`Operators must take each required photo before they can record the step.`}
        </p>
      </VStack>

      {items.length > 0 && (
        <Reorder.Group
          axis="y"
          values={items.map((item) => item.id)}
          onReorder={onReorder}
          className="flex w-full flex-col gap-2"
        >
          {items.map((item, index) => (
            <DraggableRow key={item.id} id={item.id}>
              {(dragControls) => (
                <PhotoCaptureRow
                  item={item}
                  number={index + 1}
                  error={labelError(index)}
                  isDisabled={isDisabled}
                  isUploading={uploadingId === item.id}
                  // One upload at a time: a second would race the first.
                  isUploadBlocked={uploadingId !== null}
                  dragControls={dragControls}
                  onChange={(patch) => updateItem(item.id, patch)}
                  onLabelChange={(label) =>
                    updateItem(item.id, { label }, { typed: true })
                  }
                  onLabelBlur={() => {
                    setBlurredIds((prev) => new Set(prev).add(item.id));
                    commit();
                  }}
                  onChooseImage={() => onChooseImage(item.id)}
                  onViewImage={() => setViewingId(item.id)}
                  onRemove={() =>
                    update((prev) => prev.filter((p) => p.id !== item.id))
                  }
                />
              )}
            </DraggableRow>
          ))}
        </Reorder.Group>
      )}

      {listError && (
        <p className="text-xs text-destructive">{listErrorText(listError)}</p>
      )}

      <div className="flex w-full flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<LuCirclePlus />}
          isDisabled={isDisabled || atMax}
          onClick={onAdd}
        >
          {t`Add photo`}
        </Button>
        {atMax && (
          <p className="text-xs text-muted-foreground">
            {t`A step can have up to ${MAX_PHOTO_CAPTURES} photos.`}
          </p>
        )}
      </div>

      <VStack spacing={1} className="w-full pt-2">
        <div className="flex items-center gap-2">
          <Switch
            id={`${name}-keepFullResolution`}
            variant="small"
            checked={keepFullResolution}
            disabled={isDisabled}
            onCheckedChange={(checked) => {
              setKeepFullResolution(checked);
              commitAfterRender();
            }}
          />
          <Label
            htmlFor={`${name}-keepFullResolution`}
            className="text-sm font-normal"
          >
            <Trans>Keep full resolution</Trans>
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t`Off: photos are resized to 3000 px to upload faster.`}
        </p>
      </VStack>

      <ImageZoomViewer
        open={!!viewing?.referenceImagePath}
        src={
          viewing?.referenceImagePath
            ? getPrivateUrl(viewing.referenceImagePath)
            : null
        }
        caption={viewing?.label}
        onClose={() => setViewingId(null)}
      />
    </VStack>
  );
}

function DraggableRow({
  id,
  children
}: {
  id: string;
  children: (dragControls: DragControls) => ReactNode;
}) {
  const dragControls = useDragControls();
  return (
    <Reorder.Item
      value={id}
      dragListener={false}
      dragControls={dragControls}
      className="list-none"
    >
      {children(dragControls)}
    </Reorder.Item>
  );
}

function PhotoCaptureRow({
  item,
  number,
  error,
  isDisabled,
  isUploading,
  isUploadBlocked,
  dragControls,
  onChange,
  onLabelChange,
  onLabelBlur,
  onChooseImage,
  onViewImage,
  onRemove
}: {
  item: PhotoCapture;
  number: number;
  error?: string;
  isDisabled: boolean;
  isUploading: boolean;
  isUploadBlocked: boolean;
  dragControls: DragControls;
  onChange: (patch: Partial<PhotoCapture>) => void;
  onLabelChange: (label: string) => void;
  onLabelBlur: () => void;
  onChooseImage: () => void;
  onViewImage: () => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const requiredId = `photo-capture-${item.id}-required`;
  const label = item.label || t`Photo ${number}`;

  return (
    <div className="@container flex w-full items-start gap-2 rounded-lg border bg-card p-2">
      <IconButton
        aria-label={t`Drag to reorder`}
        icon={<LuGripVertical />}
        variant="ghost"
        size="sm"
        isDisabled={isDisabled}
        className="mt-3 shrink-0 cursor-grab active:cursor-grabbing @sm:mt-5"
        onPointerDown={(e) => {
          if (!isDisabled) dragControls.start(e);
        }}
        style={{ touchAction: "none" }}
      />

      {/* The reference leads the row: it is what the operator matches. */}
      {item.referenceImagePath ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t`Reference image: ${label}`}
              className="size-12 shrink-0 overflow-hidden rounded-md border bg-muted @sm:size-16 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <img
                src={getPrivateUrl(item.referenceImagePath)}
                alt=""
                className="size-full object-cover"
              />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={onViewImage}>
              <DropdownMenuIcon icon={<LuMaximize2 />} />
              <Trans>View</Trans>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={isDisabled || isUploadBlocked}
              onClick={onChooseImage}
            >
              <DropdownMenuIcon icon={<LuRefreshCw />} />
              <Trans>Replace</Trans>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={isDisabled}
              onClick={() => onChange({ referenceImagePath: null })}
            >
              <DropdownMenuIcon icon={<LuImageOff />} />
              <Trans>Remove reference</Trans>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <button
          type="button"
          aria-label={t`Add reference image: ${label}`}
          disabled={isDisabled || isUploadBlocked}
          onClick={onChooseImage}
          className="flex size-12 shrink-0 flex-col items-center justify-center gap-1 rounded-md border border-dashed @sm:size-16 text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isUploading ? (
            <Spinner size={16} aria-hidden />
          ) : (
            <>
              <LuImagePlus className="size-4" aria-hidden />
              <span className="hidden text-xs leading-none @sm:block">
                <Trans>Reference</Trans>
              </span>
            </>
          )}
        </button>
      )}

      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="w-4 shrink-0 text-right text-xs font-medium tabular-nums text-muted-foreground">
            {number}
          </span>
          <div className="min-w-0 flex-1">
            <Input
              size="sm"
              aria-label={t`Photo ${number} label`}
              placeholder={t`What to photograph, e.g. Top view`}
              value={item.label}
              isInvalid={!!error}
              isDisabled={isDisabled}
              onChange={(e) => onLabelChange(e.target.value)}
              onBlur={onLabelBlur}
            />
          </div>
        </div>
        <div className="flex items-center gap-2 pl-6">
          <Checkbox
            id={requiredId}
            checked={item.required}
            disabled={isDisabled}
            onCheckedChange={(checked) =>
              onChange({ required: checked === true })
            }
          />
          <Label htmlFor={requiredId} className="text-xs font-normal">
            <Trans>Required</Trans>
          </Label>
        </div>
        {error && (
          <p className="pl-6 text-xs text-destructive">{t`Enter a label`}</p>
        )}
      </div>

      <IconButton
        aria-label={t`Remove photo ${number}`}
        icon={<LuX />}
        variant="ghost"
        size="sm"
        isDisabled={isDisabled}
        className="shrink-0"
        onClick={onRemove}
      />
    </div>
  );
}

/**
 * The schema's errors under the keys the server's would have: the list's at
 * `{name}.items`, a label's at `{name}.items[i].label`. A label is only
 * judged once it has been left, so a new row is not red before it is typed.
 */
function schemaErrors(
  name: string,
  value: PhotoCapturesValue,
  blurredIds: Set<string>
): Record<string, string> {
  const parsed = photoCapturesSchema.safeParse(value);
  if (parsed.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const [list, index, field] = issue.path;
    if (list !== "items") continue;
    if (index === undefined) {
      errors[`${name}.items`] ??= issue.message;
    } else if (
      field === "label" &&
      typeof index === "number" &&
      blurredIds.has(value.items[index]?.id ?? "")
    ) {
      errors[`${name}.items[${index}].label`] = issue.message;
    }
  }
  return errors;
}
