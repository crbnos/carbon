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
      ariaLabel={t`Skip approval for planning purchase orders`}
      field="skipApprovalForPlanningPurchaseOrders"
      intent="setPlanningPurchaseOrderApproval"
      value={skipApprovalForPlanningPurchaseOrders}
      on={{
        label: <Trans>Planning purchase orders skip approval</Trans>,
        detail: (
          <Trans>
            An order raised from Material Planning is released as soon as it is
            finalized, without an approval request.
          </Trans>
        ),
        saved: t`Planning purchase orders skip approval`
      }}
      off={{
        label: <Trans>Planning purchase orders need approval</Trans>,
        detail: (
          <Trans>
            An order raised from Material Planning follows the same approval
            rule as any other purchase order.
          </Trans>
        ),
        saved: t`Planning purchase orders need approval`
      }}
    />
  );
}
