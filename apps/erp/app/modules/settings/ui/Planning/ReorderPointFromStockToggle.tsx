// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans, useLingui } from "@lingui/react/macro";
import { SettingSwitchRow } from "./SettingSwitchRow";

// Whether Fixed Reorder Quantity and Maximum Quantity items plan from stock
// levels alone.

export function ReorderPointFromStockToggle({
  planReorderPointItemsFromStock
}: {
  planReorderPointItemsFromStock: boolean;
}) {
  const { t } = useLingui();
  return (
    <SettingSwitchRow
      description={
        <Trans>
          For items with a Fixed Reorder Quantity or Maximum Quantity policy,
          only the reorder point and maximum order new supply.
        </Trans>
      }
      label={t`Plan from stock levels only`}
      help={t`When on, sales orders and job materials are shown but not planned. When off, they are planned too.`}
      field="planReorderPointItemsFromStock"
      intent="setReorderPointFromStock"
      value={planReorderPointItemsFromStock}
      onSaved={t`Reorder-point items plan from stock levels only`}
      offSaved={t`Reorder-point items plan from their demand`}
    />
  );
}
