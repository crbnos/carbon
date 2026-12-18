// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { TiptapText } from "@carbon/files/markdown";
import {
  documentHasImages,
  parseMentionsFromDocument
} from "@carbon/utils/tiptap";
import type { InstructionStep } from "./types";

type TiptapDocument = Parameters<typeof parseMentionsFromDocument>[0];

/**
 * An empty step description is persisted by the ERP editors as
 * JSON.stringify({}) === "{}" (and some legacy rows carry it as a tiptap doc
 * whose only text is literally "{}"). Treat an empty object, empty doc, or
 * "{}"-only text as "no description" so we render nothing instead of a bare "{}".
 */
export function hasStepDescription(
  description: InstructionStep["description"]
): boolean {
  if (!description) return false;
  const doc = description as TiptapDocument;
  const text = TiptapText(doc).toString().trim();
  if (text.length > 0 && text !== "{}") return true;
  if (parseMentionsFromDocument(doc).length > 0) return true;
  // A step's reference imagery is frequently an image-only description (no text,
  // no @-mention). Without this the description block — and its <img> — is hidden.
  return documentHasImages(doc);
}

/** The ids of the items a step's description @-mentions. */
export function stepMentionIds(
  description: InstructionStep["description"]
): string[] {
  return hasStepDescription(description)
    ? parseMentionsFromDocument(description as TiptapDocument)
    : [];
}

/** Images on the step: slides, or pictures in its description. */
export function stepHasMedia(
  step: Pick<InstructionStep, "description" | "slides">
): boolean {
  return (
    (step.slides ?? []).some((slide) => !!slide.imagePath) ||
    documentHasImages(step.description as TiptapDocument)
  );
}
