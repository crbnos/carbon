// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@carbon/react";
import { cn, generateHTML, ImageZoomViewer } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ComponentProps, ReactNode } from "react";
import { useMemo, useState } from "react";
import { stepMentionIds } from "../description";
import type { InstructionStep, StepSlide } from "../types";
import { MentionLinks, type RenderMention } from "./MentionLinks";

type Annotations = NonNullable<
  ComponentProps<typeof ImageZoomViewer>["annotations"]
>;

const EMPTY_SLIDES: StepSlide[] = [];

/**
 * A step's reference material: its image slides (a slide is image XOR model;
 * only image slides render), the rich-text description, and the parts it
 * @-mentions. Shared by the step rows and the MES batch view.
 */
export function StepMedia({
  description,
  slides = EMPTY_SLIDES,
  showDescription,
  resolveImageUrl,
  renderMentions,
  renderMention
}: {
  description: InstructionStep["description"];
  slides?: StepSlide[];
  showDescription: boolean;
  resolveImageUrl: (path: string) => string;
  renderMentions?: (itemIds: string[]) => ReactNode;
  /** The card a hovered or pressed mention in the description opens. */
  renderMention?: RenderMention;
}) {
  const { t } = useLingui();
  const imageSlides = slides
    .flatMap((slide) =>
      slide.imagePath
        ? [
            {
              id: slide.id,
              sortOrder: slide.sortOrder ?? 0,
              url: resolveImageUrl(slide.imagePath),
              caption: slide.caption,
              // Slides copied from the method can persist annotations as a
              // non-array JSON value ({}), so normalize before the viewer maps.
              annotations: Array.isArray(slide.annotations)
                ? (slide.annotations as Annotations)
                : []
            }
          ]
        : []
    )
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const activeSlide =
    viewerIndex !== null ? (imageSlides[viewerIndex] ?? null) : null;
  const mentionIds = renderMentions ? stepMentionIds(description) : [];
  const descriptionHtml = useMemo(
    () => (showDescription ? generateHTML(description as JSONContent) : ""),
    [description, showDescription]
  );

  return (
    <>
      {imageSlides.length > 0 && (
        <div
          className={cn(
            "mt-4 grid min-w-0 gap-2",
            imageSlides.length > 1 && "md:grid-cols-2"
          )}
        >
          {imageSlides.map((slide, i) => {
            const imageNumber = i + 1;
            return (
              <div
                key={slide.id}
                className={cn(
                  "min-w-0",
                  imageSlides.length > 1 &&
                    imageSlides.length % 2 === 1 &&
                    i === imageSlides.length - 1 &&
                    "md:col-span-2"
                )}
              >
                <button
                  type="button"
                  aria-label={
                    slide.caption || `${t`Reference image`} ${imageNumber}`
                  }
                  onClick={() => setViewerIndex(i)}
                  className="w-full min-w-0 overflow-hidden rounded-lg border bg-muted/40 text-left transition-transform active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <img
                    src={slide.url}
                    alt={slide.caption || ""}
                    className="block max-h-[65vh] w-full object-contain"
                  />
                </button>
                {slide.caption && (
                  <p
                    aria-hidden="true"
                    className="mt-1 text-sm text-muted-foreground"
                  >
                    {slide.caption}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
      {showDescription && (
        <MentionLinks
          html={descriptionHtml}
          renderMention={renderMention}
          className="mb-1 mt-2 max-w-[72ch] text-sm prose prose-sm dark:prose-invert [&_img]:max-h-[65vh] [&_img]:w-full [&_img]:object-contain"
        />
      )}
      {mentionIds.length > 0 && renderMentions?.(mentionIds)}
      <ImageZoomViewer
        open={viewerIndex !== null}
        src={activeSlide?.url ?? null}
        caption={activeSlide?.caption}
        annotations={activeSlide?.annotations ?? []}
        onClose={() => setViewerIndex(null)}
      />
    </>
  );
}
