// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Status } from "@carbon/react";
import { PRODUCTION_RECORD_STATUS_COLOR_MAP } from "@carbon/utils/status-colors";
import { useLingui } from "@lingui/react/macro";

type ProductionRecordStatusProps = {
  /** `"Live"` is the record built from the job's data, with no saved version. */
  status?:
    | Database["public"]["Enums"]["productionRecordStatus"]
    | "Live"
    | null;
  className?: string;
};

function ProductionRecordStatus({
  status,
  className
}: ProductionRecordStatusProps) {
  const { t } = useLingui();
  if (!status) return null;

  if (status === "Live") {
    return (
      <Status color="gray" className={className}>
        {t`Live`}
      </Status>
    );
  }

  const color = PRODUCTION_RECORD_STATUS_COLOR_MAP[status];
  if (!color) return null;

  const labels: Record<
    Database["public"]["Enums"]["productionRecordStatus"],
    string
  > = {
    Reviewed: t`Reviewed`,
    Confirmed: t`Confirmed`,
    Superseded: t`Superseded`
  };

  return (
    <Status color={color} className={className}>
      {labels[status]}
    </Status>
  );
}

export default ProductionRecordStatus;
