// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Status } from "@carbon/react";
import { Trans } from "@lingui/react/macro";

export default function BankReconciliationStatus({
  status
}: {
  status: Database["public"]["Enums"]["bankReconciliationStatus"];
}) {
  return status === "Completed" ? (
    <Status color="green">
      <Trans>Completed</Trans>
    </Status>
  ) : (
    <Status color="blue">
      <Trans>In Progress</Trans>
    </Status>
  );
}
