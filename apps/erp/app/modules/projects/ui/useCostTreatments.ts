// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import {
  type ProjectCostTreatment,
  projectCostTreatments
} from "~/modules/projects/projects.models";

/**
 * The cost treatments as a person reads them: a name that says where the cost
 * lands, and a line on what that means. The stored values (`Statistical`,
 * `Expense`, `Contract`, `Capitalize`) are the enum's, which the API, the
 * posting code and the tests use; only the screens rename them.
 */
export function useCostTreatments() {
  const { t } = useLingui();
  return useMemo(() => {
    const labels: Record<ProjectCostTreatment, string> = {
      Statistical: t`No project accounting`,
      Expense: t`Expense`,
      Contract: t`Contract WIP`,
      Capitalize: t`Fixed Asset`
    };
    const descriptions: Record<ProjectCostTreatment, string> = {
      Statistical: t`Tracking only. Costs keep their usual accounts, tagged with the project`,
      Expense: t`R&D, bids and internal work. Costs post to Project Expense`,
      Contract: t`Customer work. Costs hold in Project WIP until revenue is earned`,
      Capitalize: t`Costs build an asset under construction until it is placed in service`
    };
    return {
      label: (value: ProjectCostTreatment) => labels[value],
      description: (value: ProjectCostTreatment) => descriptions[value],
      options: projectCostTreatments.map((value) => ({
        value,
        label: labels[value],
        helper: descriptions[value]
      }))
    };
  }, [t]);
}
