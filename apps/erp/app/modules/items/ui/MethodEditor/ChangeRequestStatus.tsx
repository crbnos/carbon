// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Status } from "@carbon/react";
import { METHOD_CHANGE_REQUEST_STATUS_COLOR_MAP } from "@carbon/utils/status-colors";
import { useLingui } from "@lingui/react/macro";

export type MethodChangeRequestStatus =
  Database["public"]["Enums"]["methodChangeRequestStatus"];

/** A method change request's status pill. */
export function ChangeRequestStatus({
  status
}: {
  status: MethodChangeRequestStatus;
}) {
  const { t } = useLingui();
  const labels: Record<MethodChangeRequestStatus, string> = {
    Open: t`Open`,
    Returned: t`Returned`,
    Approved: t`Approved`,
    Rejected: t`Rejected`,
    Withdrawn: t`Withdrawn`
  };
  return (
    <Status color={METHOD_CHANGE_REQUEST_STATUS_COLOR_MAP[status]}>
      {labels[status]}
    </Status>
  );
}
