// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn, ImageZoomViewer } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { getPrivateUrl } from "~/utils/path";

export type StepFile = {
  id: string;
  path: string;
  label: string;
  sortOrder: number;
};

/**
 * An Inspection record's photos, each labelled with the view the operator
 * took it for. A click opens the photo full size. `compact` fits a table row:
 * smaller tiles, with the label as the tooltip.
 */
export function StepFileThumbnails({
  files,
  compact = false
}: {
  files: StepFile[];
  compact?: boolean;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState<StepFile | null>(null);
  if (files.length === 0) return null;
  const sorted = [...files].sort((a, b) => a.sortOrder - b.sortOrder);

  return (
    <>
      <ul className={cn("flex gap-2", compact ? "flex-nowrap" : "flex-wrap")}>
        {sorted.map((file) => (
          <li
            key={file.id}
            className={cn(
              "flex flex-col items-center gap-1",
              compact ? "w-8" : "w-16"
            )}
          >
            <button
              type="button"
              aria-label={t`Open photo: ${file.label}`}
              title={compact ? file.label : undefined}
              onClick={() => setOpen(file)}
              className={cn(
                "overflow-hidden rounded-md border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                compact ? "size-8" : "size-16"
              )}
            >
              <img
                src={getPrivateUrl(file.path)}
                alt={file.label}
                loading="lazy"
                className="size-full object-cover"
              />
            </button>
            {!compact && (
              <span className="w-full truncate text-center text-xs text-muted-foreground">
                {file.label}
              </span>
            )}
          </li>
        ))}
      </ul>
      <ImageZoomViewer
        open={open !== null}
        src={open ? getPrivateUrl(open.path) : null}
        caption={open?.label}
        onClose={() => setOpen(null)}
      />
    </>
  );
}
