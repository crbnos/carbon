// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans, useLingui } from "@lingui/react/macro";
import { SettingSwitchRow } from "./SettingSwitchRow";

// Whether purchase orders the planning pages raise skip the approval rule when
// they are finalized.

export function PlanningPurchaseOrderApprovalToggle({
  skipApprovalForPlanningPurchaseOrders
}: {
  skipApprovalForPlanningPurchaseOrders: boolean;
}) {
  const { t } = useLingui();
  return (
    <SettingSwitchRow
      description={
        <Trans>
          Purchase orders from Material Planning are released as soon as they
          are finalized. Adding, changing or deleting a line by hand sends one
          back for approval.
        </Trans>
      }
      label={t`Skip approval for planning orders`}
      field="skipApprovalForPlanningPurchaseOrders"
      intent="setPlanningPurchaseOrderApproval"
      value={skipApprovalForPlanningPurchaseOrders}
      onSaved={t`Planning purchase orders skip approval`}
      offSaved={t`Planning purchase orders need approval`}
    />
  );
}
