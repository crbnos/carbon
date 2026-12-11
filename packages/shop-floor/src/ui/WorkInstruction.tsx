// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@carbon/react";
import { cn, generateHTML, ScrollArea } from "@carbon/react";
import { useMemo } from "react";
import type { InstructionStep } from "../types";
import { MentionLinks, type RenderMention } from "./MentionLinks";

/**
 * The operation's work instruction (tiptap JSON) as prose, in its own scroll
 * pane. With `renderMention`, its part mentions are links to the host's card.
 */
export function WorkInstruction({
  content,
  renderMention,
  className
}: {
  content: InstructionStep["description"];
  renderMention?: RenderMention;
  className?: string;
}) {
  // A hover renders again; the document only when its content changes.
  const html = useMemo(
    () => generateHTML((content ?? {}) as JSONContent),
    [content]
  );
  return (
    <ScrollArea
      className={cn(
        "flex-1 p-4 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent",
        className
      )}
    >
      <MentionLinks
        html={html}
        renderMention={renderMention}
        className="prose max-w-none dark:prose-invert [&_img]:max-h-[65vh] [&_img]:w-full [&_img]:object-contain"
      />
    </ScrollArea>
  );
}
