// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, ClientOnly, cn, Spinner } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useState } from "react";
import { LuBox, LuExpand, LuEye, LuEyeOff, LuPlay, LuX } from "react-icons/lu";

/** A pin on a reference image, placed by fraction of the image. */
export type SlideAnnotation = {
  id: string;
  x: number;
  y: number;
  label?: string | null;
  color?: string | null;
  /** The item id of the tool the pin points at. */
  toolId?: string | null;
};

/** One of a step's reference slides, with its URLs resolved by the host. */
export type AssemblySlide = {
  id: string;
  /** A slide is a picture or a 3D model, never both. */
  kind: "image" | "model";
  /** The picture; for a model, the URL its viewer loads (null when it cannot). */
  url: string | null;
  thumbnail: string | null;
  caption?: string | null;
  annotations?: readonly SlideAnnotation[] | null;
};

/** What fills the panel: a slide (its index), the finished item, or the animated playback. */
export type AssemblyReferenceSelection = number | "finished" | "playback";

/**
 * What the panel opens on for a step: the animated playback when the step has
 * one, else its first slide, else the finished item.
 */
export function defaultReferenceSelection({
  slideCount,
  playbackAvailable
}: {
  slideCount: number;
  playbackAvailable: boolean;
}): AssemblyReferenceSelection {
  return playbackAvailable ? "playback" : slideCount > 0 ? 0 : "finished";
}

/** Which reference the panel shows; it resets to `defaultReferenceSelection` on each step. */
export function useAssemblyReference({
  step,
  slideCount,
  playbackAvailable
}: {
  /** The step on screen: a change resets the panel. */
  step: number;
  slideCount: number;
  playbackAvailable: boolean;
}) {
  const [selected, setSelected] =
    useState<AssemblyReferenceSelection>("finished");
  useEffect(() => {
    setSelected(defaultReferenceSelection({ slideCount, playbackAvailable }));
  }, [step, slideCount, playbackAvailable]);
  return [selected, setSelected] as const;
}

/** The picture the panel shows for a selection: a picture slide, else the finished item. */
export function referenceImage(
  selected: AssemblyReferenceSelection,
  slides: readonly AssemblySlide[],
  finishedImage: string | null
): string | null {
  const slide = typeof selected === "number" ? slides[selected] : undefined;
  return slide?.kind === "image" ? (slide.url ?? finishedImage) : finishedImage;
}

/** The pins of the selected slide; none for the finished item or the playback. */
export function referenceAnnotations(
  selected: AssemblyReferenceSelection,
  slides: readonly AssemblySlide[]
): readonly SlideAnnotation[] {
  return typeof selected === "number"
    ? (slides[selected]?.annotations ?? [])
    : [];
}

// The panel's media heights follow the viewport on the MES; a host drawing
// the screen in a frame sets `--op-vh` to one hundredth of the frame's height.
// The media stays under half the screen, so the step's instructions show too.
const MEDIA_BOX =
  "relative mx-auto h-[calc(var(--op-vh,1vh)*40)] max-h-[480px] min-h-[200px] w-full overflow-hidden rounded-lg border border-border bg-muted/40 op-max-md:h-[calc(var(--op-vh,1vh)*30)]";

/** The picture with its pins; a tap opens it full screen. */
function ReferencePicture({
  src,
  pinsKey,
  annotations,
  toolNameById,
  showPins,
  onShowPinsChange,
  onOpenImage
}: {
  src: string;
  /** A change of slide closes the open pin. */
  pinsKey: string;
  annotations: readonly SlideAnnotation[];
  toolNameById?: ReadonlyMap<string, string>;
  showPins: boolean;
  onShowPinsChange: (show: boolean) => void;
  onOpenImage?: () => void;
}) {
  const { t } = useLingui();
  return (
    <div className="relative mx-auto w-full max-w-full overflow-hidden rounded-lg border border-border bg-muted/40">
      <img
        src={src}
        alt={t`Assembly reference`}
        className="block h-auto max-h-[min(calc(var(--op-vh,1vh)*40),480px)] w-full object-contain op-max-md:max-h-[calc(var(--op-vh,1vh)*30)]"
      />
      {showPins && (
        <SlidePins
          key={pinsKey}
          annotations={annotations}
          toolNameById={toolNameById}
        />
      )}
      <button
        type="button"
        aria-label={t`View image full screen`}
        onClick={onOpenImage}
        className="absolute inset-0"
      />
      {annotations.length > 0 && (
        <Button
          variant="secondary"
          size="sm"
          className="absolute left-2 top-2 z-10 gap-1.5"
          leftIcon={
            showPins ? (
              <LuEye className="size-4" />
            ) : (
              <LuEyeOff className="size-4" />
            )
          }
          onClick={(e) => {
            e.stopPropagation();
            onShowPinsChange(!showPins);
          }}
        >
          {showPins ? t`Hide pins` : t`Show pins`}
        </Button>
      )}
      <span className="pointer-events-none absolute right-2 top-2 z-10 flex items-center justify-center rounded-md bg-background/80 p-1.5 text-muted-foreground shadow-sm">
        <LuExpand className="size-4" />
      </span>
    </div>
  );
}

/** A model slide in the host's viewer, which has its own orbit and zoom: no full screen, no pins. */
function ReferenceModel({
  slide,
  index,
  renderModel
}: {
  slide: AssemblySlide;
  index: number;
  renderModel?: (slide: AssemblySlide, index: number) => ReactNode;
}) {
  const { t } = useLingui();
  return (
    <div className={MEDIA_BOX}>
      {slide.url && renderModel ? (
        renderModel(slide, index)
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-muted-foreground">
          <LuBox className="size-8" />
          <span className="text-xs">{t`Model unavailable`}</span>
        </div>
      )}
    </div>
  );
}

function ReferencePlayback({ playback }: { playback: () => ReactNode }) {
  return (
    <div className={MEDIA_BOX}>
      <ClientOnly
        fallback={
          <div className="flex h-full w-full items-center justify-center">
            <Spinner className="h-8 w-8" />
          </div>
        }
      >
        {playback}
      </ClientOnly>
    </div>
  );
}

const THUMB =
  "relative flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border-2 bg-muted/40";

/** The strip that picks the playback or a slide. */
function ReferenceStrip({
  selected,
  onSelect,
  slides,
  hasPlayback
}: {
  selected: AssemblyReferenceSelection;
  onSelect: (selected: AssemblyReferenceSelection) => void;
  slides: readonly AssemblySlide[];
  hasPlayback: boolean;
}) {
  const { t } = useLingui();
  return (
    <div className="flex shrink-0 items-center gap-2">
      {hasPlayback && (
        <button
          type="button"
          aria-label={t`Animated assembly step`}
          title={t`Animated assembly step`}
          onClick={() => onSelect("playback")}
          className={cn(
            THUMB,
            selected === "playback" ? "border-foreground" : "border-transparent"
          )}
        >
          <LuPlay className="size-5 text-muted-foreground" />
          <ModelMark />
        </button>
      )}
      {slides.map((slide, i) => {
        const number = i + 1;
        return (
          <button
            key={slide.id}
            type="button"
            aria-label={slide.caption || t`Slide ${number}`}
            title={slide.caption ?? undefined}
            onClick={() => onSelect(i)}
            className={cn(
              THUMB,
              selected === i ? "border-foreground" : "border-transparent"
            )}
          >
            {slide.thumbnail ? (
              <img
                src={slide.thumbnail}
                alt=""
                className="h-full w-full object-contain"
              />
            ) : (
              <LuBox className="size-5 text-muted-foreground" />
            )}
            {slide.kind === "model" && <ModelMark />}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The step's reference: the animated playback, a model slide in the host's
 * viewer, or a picture with its pins (a tap opens it full screen), then a
 * strip to pick another. Renders nothing when the step has none of them.
 */
export function AssemblyReference({
  selected,
  onSelect,
  slides,
  finishedImage,
  playback,
  renderModel,
  toolNameById,
  showPins,
  onShowPinsChange,
  onOpenImage
}: {
  selected: AssemblyReferenceSelection;
  onSelect: (selected: AssemblyReferenceSelection) => void;
  slides: readonly AssemblySlide[];
  /** The finished item's picture: the fallback when a step has no slide. */
  finishedImage: string | null;
  /** The animated playback of this step, when it has one. Rendered in the browser only. */
  playback?: (() => ReactNode) | null;
  /** The host's 3D viewer for a model slide with a URL. */
  renderModel?: (slide: AssemblySlide, index: number) => ReactNode;
  toolNameById?: ReadonlyMap<string, string>;
  /** The host keeps it, so it survives a switch to another tab. */
  showPins: boolean;
  onShowPinsChange: (show: boolean) => void;
  /** Opens the shown picture full screen. */
  onOpenImage?: () => void;
}) {
  const mainImage = referenceImage(selected, slides, finishedImage);
  const selectedIndex = typeof selected === "number" ? selected : -1;
  const selectedSlide = slides[selectedIndex] ?? null;
  const caption = selectedSlide?.caption ?? null;

  if (!playback && slides.length === 0 && !mainImage) return null;

  let media: ReactNode = null;
  if (selected === "playback" && playback) {
    media = <ReferencePlayback playback={playback} />;
  } else if (selectedSlide?.kind === "model") {
    media = (
      <ReferenceModel
        slide={selectedSlide}
        index={selectedIndex}
        renderModel={renderModel}
      />
    );
  } else if (mainImage) {
    media = (
      <ReferencePicture
        src={mainImage}
        pinsKey={String(selected)}
        annotations={referenceAnnotations(selected, slides)}
        toolNameById={toolNameById}
        showPins={showPins}
        onShowPinsChange={onShowPinsChange}
        onOpenImage={onOpenImage}
      />
    );
  }

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border p-4">
      {media}

      {caption && (
        <p className="shrink-0 truncate text-center text-xs text-muted-foreground">
          {caption}
        </p>
      )}

      <ReferenceStrip
        selected={selected}
        onSelect={onSelect}
        slides={slides}
        hasPlayback={!!playback}
      />
    </div>
  );
}

function ModelMark() {
  return (
    <span className="pointer-events-none absolute bottom-0.5 right-0.5 rounded bg-background/80 px-0.5 text-[0.5rem] font-semibold text-muted-foreground">
      3D
    </span>
  );
}

/**
 * Numbered pins over a reference picture. A pin with a note or a tool opens
 * them in a bar along the picture's foot on tap (a shop floor screen has no
 * hover); one without stays inert, so a tap falls through to full screen.
 * The parent is sized to the picture.
 */
export function SlidePins({
  annotations,
  toolNameById
}: {
  annotations: readonly SlideAnnotation[];
  toolNameById?: ReadonlyMap<string, string>;
}) {
  const { t } = useLingui();
  const [openPinId, setOpenPinId] = useState<string | null>(null);

  if (annotations.length === 0) return null;

  const openIndex = annotations.findIndex((p) => p.id === openPinId);
  const openPin = openIndex >= 0 ? annotations[openIndex] : null;
  const openToolName = openPin?.toolId
    ? toolNameById?.get(openPin.toolId)
    : undefined;

  return (
    <>
      {annotations.map((pin, i) => {
        const toolName = pin.toolId ? toolNameById?.get(pin.toolId) : undefined;
        const hasDetail = Boolean(toolName || pin.label);
        const isOpen = pin.id === openPinId;
        const number = i + 1;
        const name = t`Annotation ${number}`;
        return (
          <button
            key={pin.id}
            type="button"
            disabled={!hasDetail}
            aria-label={[name, toolName, pin.label].filter(Boolean).join(": ")}
            onClick={(e) => {
              e.stopPropagation();
              setOpenPinId((cur) => (cur === pin.id ? null : pin.id));
            }}
            className={cn(
              "absolute z-20 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white text-xs font-semibold text-white shadow-md transition-transform",
              hasDetail
                ? "cursor-pointer active:scale-[0.96]"
                : "pointer-events-none",
              isOpen && "ring-2 ring-white ring-offset-1 ring-offset-black/40"
            )}
            style={{
              left: `${pin.x * 100}%`,
              top: `${pin.y * 100}%`,
              backgroundColor: pin.color ?? "#ef4444"
            }}
          >
            {number}
          </button>
        );
      })}

      {openPin && (openToolName || openPin.label) && (
        <div className="absolute inset-x-0 bottom-0 z-20 flex items-start gap-2 bg-background/90 px-3 py-2 text-left shadow-sm backdrop-blur-sm">
          <span
            className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[0.6875rem] font-semibold text-white"
            style={{ backgroundColor: openPin.color ?? "#ef4444" }}
          >
            {openIndex + 1}
          </span>
          <div className="min-w-0 flex-1">
            {openToolName && (
              <div className="truncate text-sm font-semibold text-foreground">
                {openToolName}
              </div>
            )}
            {openPin.label && (
              <div className="text-xs text-muted-foreground">
                {openPin.label}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label={t`Dismiss annotation`}
            onClick={(e) => {
              e.stopPropagation();
              setOpenPinId(null);
            }}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <LuX className="size-4" />
          </button>
        </div>
      )}
    </>
  );
}
