// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { Button, cn, HStack, PrefetchLink, VStack } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuCirclePlus } from "react-icons/lu";
import { useNavigate, useParams } from "react-router";
import { Empty, ItemThumbnail } from "~/components";
import Money from "~/components/Money";
import {
  useDateFormatter,
  useOptimisticLocation,
  usePermissions,
  useRouteData,
  useBaseCurrency
} from "~/hooks";
import { isProjectBillingMethod } from "~/modules/sales/sales.models";
import { path } from "~/utils/path";
import { useBillingMethodLabels } from "./ContractLineBillingFields";
import type { ContractLine, ContractRouteData } from "./types";

/** The contract's lines, one-time first then recurring, as one list like a
 *  sales order's line items. Each line's rate says which it is ("per month",
 *  "one-time"), so the list needs no section headings. */
export default function ContractExplorer() {
  const { id } = useParams();
  if (!id) throw new Error("Could not find id");

  const routeData = useRouteData<ContractRouteData>(path.to.contract(id));
  const permissions = usePermissions();
  const navigate = useNavigate();

  const contract = routeData?.contract;
  const lines = routeData?.lines ?? [];
  const isDraft = contract?.status === "Draft";
  const canAdd =
    isDraft && permissions.has(Permissions.Sales.ServiceContracts.Create);

  if (!contract) return null;

  // A line an amendment replaced keeps its history but no longer bills past
  // its end date.
  const replaced = new Set(
    lines
      .map((line) => line.amendsLineId)
      .filter((lineId): lineId is string => Boolean(lineId))
  );
  const ordered = [
    ...lines.filter((line) => line.revenueType === "One-time"),
    ...lines.filter((line) => line.revenueType === "Recurring")
  ];

  const addLine = () => navigate(path.to.newContractLine(id));

  return (
    <VStack className="w-full h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] justify-between">
      <VStack
        className="flex-1 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
        spacing={0}
      >
        {ordered.length > 0 ? (
          ordered.map((line) => (
            <ExplorerLine
              key={line.id}
              contractId={id}
              line={line}
              currencyCode={contract.currencyCode}
              isReplaced={replaced.has(line.id)}
            />
          ))
        ) : (
          <Empty>
            {isDraft && (
              <Button
                isDisabled={!canAdd}
                leftIcon={<LuCirclePlus />}
                variant="secondary"
                onClick={addLine}
              >
                <Trans>Add Line</Trans>
              </Button>
            )}
          </Empty>
        )}
      </VStack>
      {isDraft && (
        <div className="w-full flex border-t border-border p-4">
          <Button
            className="w-full"
            isDisabled={!canAdd}
            leftIcon={<LuCirclePlus />}
            variant="secondary"
            onClick={addLine}
          >
            <Trans>Add Line</Trans>
          </Button>
        </div>
      )}
    </VStack>
  );
}

function ExplorerLine({
  contractId,
  line,
  currencyCode,
  isReplaced
}: {
  contractId: string;
  line: ContractLine;
  currencyCode: string | null;
  isReplaced: boolean;
}) {
  const baseCurrency = useBaseCurrency();
  const { t } = useLingui();
  const location = useOptimisticLocation();
  const { formatDate } = useDateFormatter();

  const billingLabels = useBillingMethodLabels();
  // A Time & Materials or Cost Plus line opens on its billing: funding, rates
  // and items. Its details stay one click away there.
  const isBilling = isProjectBillingMethod(line.billingMethod);
  const to = isBilling
    ? path.to.contractLineBilling(contractId, line.id)
    : path.to.contractLine(contractId, line.id);
  const isSelected =
    location.pathname === to ||
    location.pathname === path.to.contractLine(contractId, line.id);

  const rateUnitLabels: Record<
    NonNullable<ContractLine["rateUnit"]>,
    string
  > = {
    Day: t`per day`,
    Week: t`per week`,
    Month: t`per month`,
    Quarter: t`per quarter`,
    Year: t`per year`
  };
  const title = line.description || line.item?.name || line.itemId;

  return (
    <HStack
      className={cn(
        "group w-full p-2 items-center border-b hover:bg-accent/30 cursor-pointer relative",
        isSelected && "bg-accent/60 hover:bg-accent/50"
      )}
    >
      {/* A real link, stretched over the row, so the line is reachable and
          says where it goes. */}
      <PrefetchLink
        to={to}
        className="flex min-w-0 flex-grow outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
      >
        <HStack spacing={2} className="flex-grow min-w-0">
          <ItemThumbnail type="Service" />
          <VStack spacing={0} className="min-w-0 flex-1">
            <span
              className={cn(
                "font-semibold line-clamp-1 w-full",
                isReplaced && "line-through text-muted-foreground"
              )}
            >
              {title}
            </span>
            {isBilling ? (
              <span className="text-muted-foreground text-xs truncate w-full">
                {billingLabels[line.billingMethod]}
              </span>
            ) : (
              <span className="text-muted-foreground text-xs truncate w-full">
                <span className="tabular-nums">{Number(line.quantity)}</span>
                {" × "}
                <Money
                  value={line.rate}
                  currency={currencyCode ?? baseCurrency}
                  rate
                />
                {line.revenueType === "Recurring"
                  ? line.rateUnit
                    ? ` ${rateUnitLabels[line.rateUnit]}`
                    : ""
                  : ` ${t`one-time`}`}
              </span>
            )}
            {isReplaced && line.endDate && (
              <span className="text-muted-foreground text-xs truncate w-full">
                <Trans>until {formatDate(line.endDate)}</Trans>
              </span>
            )}
          </VStack>
        </HStack>
      </PrefetchLink>
    </HStack>
  );
}
