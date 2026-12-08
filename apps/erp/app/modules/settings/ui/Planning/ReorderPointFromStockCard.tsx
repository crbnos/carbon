// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { serviceErrorMessage, useAction } from "@carbon/query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  HStack,
  Switch,
  toast,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";

// One settings card = one saved concern (archetype F): whether Fixed Reorder
// Quantity and Maximum Quantity items plan from stock levels alone.

export function ReorderPointFromStockCard({
  planReorderPointItemsFromStock
}: {
  planReorderPointItemsFromStock: boolean;
}) {
  const { t } = useLingui();
  const [enabled, setEnabled] = useState(planReorderPointItemsFromStock);
  const fetcher = useAction({
    onSuccess: ({ data }) => {
      toast.success(
        data?.planReorderPointItemsFromStock
          ? t`Reorder-point items plan from stock levels only`
          : t`Reorder-point items plan from their demand`
      );
    },
    onError: (result) => {
      // the switch moved before the save: put it back
      setEnabled(planReorderPointItemsFromStock);
      toast.error(
        serviceErrorMessage(result) ?? t`Failed to update the setting`
      );
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Reorder-Point Items</Trans>
        </CardTitle>
        <CardDescription>
          <Trans>
            How MRP plans items whose reordering policy is Fixed Reorder
            Quantity or Maximum Quantity.
          </Trans>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <HStack className="justify-between items-center">
          <VStack className="items-start" spacing={1}>
            <span className="font-medium">
              {enabled ? (
                <Trans>Plan from stock levels only</Trans>
              ) : (
                <Trans>Plan from stock levels and demand</Trans>
              )}
            </span>
            <span className="text-sm text-muted-foreground">
              {enabled ? (
                <Trans>
                  Only the reorder point and maximum order new supply. Sales
                  orders, job materials and forecasts are shown but not planned.
                  Project demand is still planned.
                </Trans>
              ) : (
                <Trans>
                  Sales orders, job materials and the demand of parent items
                  take stock down, and the reorder point orders more.
                </Trans>
              )}
            </span>
          </VStack>
          <Switch
            aria-label={t`Plan reorder-point items from stock levels only`}
            checked={enabled}
            disabled={fetcher.state !== "idle"}
            onCheckedChange={(checked) => {
              setEnabled(checked);
              fetcher.submit(
                {
                  intent: "setReorderPointFromStock",
                  enabled: checked.toString()
                },
                { method: "post" }
              );
            }}
          />
        </HStack>
      </CardContent>
    </Card>
  );
}
