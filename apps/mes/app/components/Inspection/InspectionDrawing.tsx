// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ClientOnly, Spinner } from "@carbon/react";
import type {
  InspectionLotState,
  InspectionModel
} from "@carbon/shop-floor/ui";
import { lazy, Suspense } from "react";
import { useUser } from "#/hooks";

const InspectionDrawingPane = lazy(() => import("./InspectionDrawingPane"));
const ModelUploadPreview = lazy(
  () => import("@carbon/viewer/model-upload-preview")
);

/**
 * A lot's drawing in the MES, for `InspectionRun`'s `drawing`: the model of a PMI
 * plan, else the PDF with the lot's balloons. Both load in the browser only.
 */
export function InspectionDrawing({
  lot,
  pdfUrl,
  model
}: {
  lot: InspectionLotState;
  pdfUrl: string | null;
  model: InspectionModel | null;
}) {
  const user = useUser();
  const spinner = (
    <div className="flex h-full items-center justify-center">
      <Spinner />
    </div>
  );
  return (
    <ClientOnly fallback={spinner}>
      {() => (
        <Suspense fallback={spinner}>
          {model ? (
            <ModelUploadPreview
              modelUploadId={model.modelUploadId}
              modelPath={model.modelPath}
              companyId={user.company.id}
              pmiLinks={lot.pmiLinks}
              selectedLinkId={lot.activeFeatureId}
              onLinkSelect={lot.setActiveFeatureId}
              className="h-full rounded-none"
            />
          ) : (
            <InspectionDrawingPane
              pdfUrl={pdfUrl!}
              balloons={lot.drawingBalloons}
              activeFeatureId={lot.activeFeatureId}
              onBalloonClick={lot.setActiveFeatureId}
            />
          )}
        </Suspense>
      )}
    </ClientOnly>
  );
}
