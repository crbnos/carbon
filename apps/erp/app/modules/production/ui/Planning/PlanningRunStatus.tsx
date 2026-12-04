// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Status } from "@carbon/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

type PlanningRunStatusValue = Database["public"]["Enums"]["planningRunStatus"];

const COLOR_MAP: Record<PlanningRunStatusValue, "green" | "gray" | "red"> = {
  Succeeded: "green",
  Skipped: "gray",
  Failed: "red"
};

const LABEL_MAP: Record<PlanningRunStatusValue, MessageDescriptor> = {
  Succeeded: msg`Succeeded`,
  Skipped: msg`Skipped`,
  Failed: msg`Failed`
};

/** The outcome badge of one MRP run. */
export function PlanningRunStatus({
  status
}: {
  status: PlanningRunStatusValue;
}) {
  const { t } = useLingui();
  return <Status color={COLOR_MAP[status]}>{t(LABEL_MAP[status])}</Status>;
}
