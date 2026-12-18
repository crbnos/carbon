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
      label={t`Plan from stock levels only`}
      help={t`When on, only the reorder point and maximum order new supply. Sales orders and job materials are shown but not planned. When off, they are planned too.`}
      field="planReorderPointItemsFromStock"
      intent="setReorderPointFromStock"
      value={planReorderPointItemsFromStock}
      onSaved={t`Reorder-point items plan from stock levels only`}
      offSaved={t`Reorder-point items plan from their demand`}
    />
  );
}
