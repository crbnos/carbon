// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn, Spinner } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { lazy, Suspense, useState } from "react";

// Lazy: the PDF engine loads only where a preview is shown.
const PreviewPages = lazy(
  () => import("./DocumentTemplateEditor/PreviewPages")
);

/** A PDF drawn page by page with pdf.js, the same in every browser and with
 *  no viewer toolbar. A new `file` replaces the shown one once it is drawn. */
export default function PdfPreview({
  file,
  label,
  className
}: {
  file: string;
  label: string;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);

  return (
    <section
      aria-label={label}
      className={cn(
        "relative h-full min-h-0 w-full flex-1 bg-muted/50 p-4",
        className
      )}
    >
      {failed === file ? (
        <p className="grid h-full place-items-center text-sm text-muted-foreground">
          <Trans>The preview could not be shown.</Trans>
        </p>
      ) : (
        <Suspense
          fallback={
            <div className="grid h-full place-items-center">
              <Spinner className="size-5" />
            </div>
          }
        >
          <PreviewPages file={file} onDrawFailed={() => setFailed(file)} />
        </Suspense>
      )}
    </section>
  );
}
