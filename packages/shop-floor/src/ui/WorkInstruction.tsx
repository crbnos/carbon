// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@carbon/react";
import { cn, generateHTML, ScrollArea } from "@carbon/react";
import type { InstructionStep } from "../types";

/** The operation's work instruction (tiptap JSON) as prose, in its own scroll pane. */
export function WorkInstruction({
  content,
  className
}: {
  content: InstructionStep["description"];
  className?: string;
}) {
  return (
    <ScrollArea
      className={cn(
        "flex-1 p-4 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent",
        className
      )}
    >
      <div
        className="prose max-w-none dark:prose-invert [&_img]:max-h-[65vh] [&_img]:w-full [&_img]:object-contain"
        dangerouslySetInnerHTML={{
          __html: generateHTML((content ?? {}) as JSONContent)
        }}
      />
    </ScrollArea>
  );
}
