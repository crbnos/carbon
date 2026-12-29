// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ScanConfirmation } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { path } from "#/utils/path";

/**
 * A traveler's start or end link opened from another site (a phone's camera
 * app): names the operation and job, and writes only when the operator taps
 * `confirmLabel`.
 */
export function ScannedOperationConfirmation({
  operation,
  confirmLabel
}: {
  operation: {
    description: string | null;
    jobReadableId: string | null;
    itemReadableId: string | null;
    itemName: string | null;
  };
  confirmLabel: string;
}) {
  const { t } = useLingui();

  return (
    <ScanConfirmation
      title={operation.description || t`Operation`}
      details={[
        operation.jobReadableId,
        operation.itemReadableId,
        operation.itemName
      ]}
      confirmLabel={confirmLabel}
      cancelTo={path.to.operations}
    />
  );
}
