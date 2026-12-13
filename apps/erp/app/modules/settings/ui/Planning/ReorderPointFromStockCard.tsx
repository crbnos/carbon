// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans, useLingui } from "@lingui/react/macro";
import { SettingSwitchCard } from "./SettingSwitchCard";

// Whether Fixed Reorder Quantity and Maximum Quantity items plan from stock
// levels alone.

export function ReorderPointFromStockCard({
  planReorderPointItemsFromStock
}: {
  planReorderPointItemsFromStock: boolean;
}) {
  const { t } = useLingui();
  return (
    <SettingSwitchCard
      title={<Trans>Reorder-Point Items</Trans>}
      description={
        <Trans>
          How MRP plans items whose reordering policy is Fixed Reorder Quantity
          or Maximum Quantity.
        </Trans>
      }
      ariaLabel={t`Plan reorder-point items from stock levels only`}
      field="planReorderPointItemsFromStock"
      intent="setReorderPointFromStock"
      value={planReorderPointItemsFromStock}
      on={{
        label: <Trans>Plan from stock levels only</Trans>,
        detail: (
          <Trans>
            Only the reorder point and maximum order new supply. Sales orders,
            job materials and the demand of parent items are shown but not
            planned. Demand for a project with its own project stock is still
            planned.
          </Trans>
        ),
        saved: t`Reorder-point items plan from stock levels only`
      }}
      off={{
        label: <Trans>Plan from stock levels and demand</Trans>,
        detail: (
          <Trans>
            Sales orders, job materials and the demand of parent items take
            stock down, and the reorder point orders more.
          </Trans>
        ),
        saved: t`Reorder-point items plan from their demand`
      }}
    />
  );
}
