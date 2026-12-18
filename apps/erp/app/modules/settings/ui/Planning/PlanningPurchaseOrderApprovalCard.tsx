// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans, useLingui } from "@lingui/react/macro";
import { SettingSwitchCard } from "./SettingSwitchCard";

// Whether purchase orders the planning pages raise skip the approval rule when
// they are finalized.

export function PlanningPurchaseOrderApprovalCard({
  skipApprovalForPlanningPurchaseOrders
}: {
  skipApprovalForPlanningPurchaseOrders: boolean;
}) {
  const { t } = useLingui();
  return (
    <SettingSwitchCard
      title={<Trans>Purchase Order Approval</Trans>}
      description={
        <Trans>
          Purchase orders created from Material Planning can be finalized
          without going through the approval rule. Adding, changing or deleting
          a line on one by hand sends it back through approval.
        </Trans>
      }
      label={t`Skip approval for planning orders`}
      help={t`When on, a purchase order from Material Planning is released as soon as it is finalized. When off, it needs approval like any other purchase order.`}
      field="skipApprovalForPlanningPurchaseOrders"
      intent="setPlanningPurchaseOrderApproval"
      value={skipApprovalForPlanningPurchaseOrders}
      onSaved={t`Planning purchase orders skip approval`}
      offSaved={t`Planning purchase orders need approval`}
    />
  );
}
