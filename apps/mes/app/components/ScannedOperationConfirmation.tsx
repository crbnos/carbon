// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ScanConfirmation } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { path } from "#/utils/path";

/**
 * A traveler's or kanban card's start or end link opened from outside Carbon
 * (a phone's camera app): names the card, the operation and the job, and
 * writes only when the operator taps `confirmLabel`.
 */
export function ScannedOperationConfirmation({
  operation,
  note,
  confirmLabel
}: {
  operation: {
    /** The kanban card the link came from, when it is the job's. */
    kanbanId: string | null;
    description: string | null;
    jobReadableId: string | null;
    itemReadableId: string | null;
    itemName: string | null;
  };
  note?: string | null;
  confirmLabel: string;
}) {
  const { t } = useLingui();

  return (
    <ScanConfirmation
      title={operation.description || t`Operation`}
      details={[
        operation.kanbanId ? t`Kanban ${operation.kanbanId}` : null,
        operation.jobReadableId,
        operation.itemReadableId,
        operation.itemName
      ]}
      note={note}
      confirmLabel={confirmLabel}
      cancelTo={path.to.operations}
    />
  );
}
