// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ITEM_TYPE_PAGES } from "@carbon/database/access";
import type {
  CutoverInventoryAccountValue,
  CutoverInventoryValuedItem
} from "@carbon/database/accounting-cutover-reads";
import { useAction } from "@carbon/query";
import {
  Button,
  HStack,
  NumberField,
  NumberInput,
  Table,
  Tbody,
  Td,
  Tfoot,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  toast
} from "@carbon/react";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { Link } from "react-router";
import Money from "~/components/Money";
import {
  useCurrencyDecimals,
  usePermissions,
  useQuantityFormatter,
  useUser,
  useBaseCurrency
} from "~/hooks";
import { accountingActivationGate } from "~/modules/accounting/accounting.models";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import { itemType } from "~/modules/shared/shared.models";
import { path } from "~/utils/path";
import { accountLabel, useAccountsById } from "./ActivationSteps";

/**
 * Per item, the on-hand quantity at the cutover and the unit cost the enable
 * resets its stock to, then the opening value per inventory account. The
 * values come from the server (`getCutoverInventoryValuation`), valued as the
 * opening journal values them. An Average item's cost is `itemCost.unitCost`,
 * so its edit saves the item. A FIFO or LIFO item's cost is its layer value
 * unless a cost is typed here, which the route keeps for the enable. A
 * Standard item uses its standard cost and stays read-only.
 */
export default function InventoryCostTable({
  items,
  accounts,
  total
}: {
  items: CutoverInventoryValuedItem[];
  accounts: CutoverInventoryAccountValue[];
  total: number;
}) {
  const baseCurrency = useBaseCurrency();
  const accountsById = useAccountsById();

  return (
    <div className="flex w-full flex-col gap-8">
      <Table>
        <Thead>
          <Tr>
            <Th>
              <Trans>Item</Trans>
            </Th>
            <Th>
              <Trans>Costing Method</Trans>
            </Th>
            <Th className="text-right">
              <Trans>On Hand</Trans>
            </Th>
            <Th className="w-48 text-right">
              <Trans>Unit Cost</Trans>
            </Th>
            <Th className="text-right">
              <Trans>Value</Trans>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {items.length === 0 ? (
            <Tr>
              <Td colSpan={5} className="text-center text-muted-foreground">
                <Trans>No item has stock on hand at the cutover date.</Trans>
              </Td>
            </Tr>
          ) : (
            items.map((item) => (
              <InventoryCostRow key={item.itemId} item={item} />
            ))
          )}
        </Tbody>
      </Table>

      <Table>
        <Thead>
          <Tr>
            <Th>
              <Trans>Inventory Account</Trans>
            </Th>
            <Th className="text-right">
              <Trans>Opening Value</Trans>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {accounts.map((account) => (
            <Tr key={account.accountId}>
              <Td>{accountLabel(accountsById, account.accountId)}</Td>
              <Td className="text-right tabular-nums">
                <Money value={account.value} currency={baseCurrency} />
              </Td>
            </Tr>
          ))}
        </Tbody>
        <Tfoot>
          <Tr>
            <Th>
              <Trans>Total</Trans>
            </Th>
            <Th className="text-right tabular-nums">
              <Money value={total} currency={baseCurrency} />
            </Th>
          </Tr>
        </Tfoot>
      </Table>
    </div>
  );
}

/**
 * A unit cost that saves when typed and committed (Enter or blur), but not on
 * each arrow-key step, so stepping keeps focus and saves once on blur.
 */
function CostInput({
  label,
  value,
  formatOptions,
  onCommit
}: {
  label: string;
  value: number;
  formatOptions: Intl.NumberFormatOptions;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  // Refs, not state: react-aria's commit and our handlers run in one event,
  // so state read there is a render behind.
  const latest = useRef(value);
  const sent = useRef(value);
  const stepping = useRef(false);
  const commit = (next: number) => {
    if (!Number.isFinite(next) || next === sent.current) return;
    sent.current = next;
    onCommit(next);
  };
  return (
    // Capture phase: react-aria steps (and calls onChange) in its own keydown,
    // before a handler on the field would run.
    <div
      className="w-32"
      onKeyDownCapture={(e) => {
        stepping.current = STEP_KEYS.has(e.key);
      }}
    >
      <NumberField
        aria-label={label}
        value={draft}
        minValue={0}
        step={INPUT_STEP.rate}
        formatOptions={formatOptions}
        onChange={(next) => {
          latest.current = next;
          setDraft(next);
          if (!stepping.current) commit(next);
          stepping.current = false;
        }}
        onBlur={() => commit(latest.current)}
      >
        <NumberInput size="sm" className="h-7 w-32 text-right tabular-nums" />
      </NumberField>
    </div>
  );
}

const STEP_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown"]);

/** Whether an item type has a details page to link to. */
function isLinkableItemType(type: string): type is (typeof itemType)[number] {
  return (itemType as readonly string[]).includes(type);
}

function InventoryCostRow({ item }: { item: CutoverInventoryValuedItem }) {
  const { t } = useLingui();
  const baseCurrency = useBaseCurrency();
  const formatQuantity = useQuantityFormatter();
  const { company } = useUser();
  const currencyDecimals = useCurrencyDecimals(company.baseCurrencyCode);
  const permissions = usePermissions();

  const save = useAction<{ error: string | null }>({
    onError: (result) => toast.error(result.error ?? t`Failed to save the cost`)
  });
  // A service function's refusal is toasted by `useAction` itself.
  const saveOpening = useAction();

  const costingMethodLabels: Record<string, string> = {
    Standard: t`Standard`,
    Average: t`Average`,
    FIFO: t`FIFO`,
    LIFO: t`LIFO`
  };
  const isAverage = item.costingMethod === "Average";
  const isLayered =
    item.costingMethod === "FIFO" || item.costingMethod === "LIFO";
  // An Average cost is saved on the item, so it takes the permission to edit
  // the item's page. A FIFO or LIFO cost is kept for the cutover only, so it
  // takes accounting setup.
  const editor = isLayered
    ? permissions.has(accountingActivationGate("Edit")) && {
        pending: saveOpening.isPending,
        submit: (unitCost: string) =>
          saveOpening.submit(
            { itemId: item.itemId, unitCost },
            { method: "post" }
          )
      }
    : isAverage &&
      permissions.has({ [ITEM_TYPE_PAGES[item.type]]: "Edit" }) && {
        pending: save.isPending,
        submit: (unitCost: string) =>
          save.submit(
            { unitCost },
            { method: "post", action: path.to.itemCostUpdate(item.itemId) }
          )
      };
  const layerCostNote = (
    <Trans>
      The value of the cost layers dated before the cutover:{" "}
      <Money value={item.layerUnitCost ?? 0} currency={baseCurrency} rate />
    </Trans>
  );
  const readOnlyNote = isAverage ? (
    <Trans>
      The average cost of the item. Changing it needs permission to edit parts.
    </Trans>
  ) : !isLayered ? (
    <Trans>The standard cost of the item.</Trans>
  ) : item.costOverridden ? (
    <Trans>
      A cost entered for the cutover. Changing it needs permission to update
      accounting setup.
    </Trans>
  ) : (
    layerCostNote
  );
  const linkType = isLinkableItemType(item.type) ? item.type : null;

  return (
    <Tr>
      <Td>
        <div className="flex flex-col">
          {linkType &&
          permissions.has({ [ITEM_TYPE_PAGES[linkType]]: "View" }) ? (
            <Link
              to={getLinkToItemDetails(linkType, item.itemId)}
              className="font-medium text-primary hover:underline"
            >
              {item.readableId}
            </Link>
          ) : (
            <span className="font-medium">{item.readableId}</span>
          )}
          <span className="text-xs text-muted-foreground">{item.name}</span>
        </div>
      </Td>
      <Td>{costingMethodLabels[item.costingMethod] ?? item.costingMethod}</Td>
      <Td className="text-right tabular-nums">
        {formatQuantity(item.quantity)}
      </Td>
      <Td className="text-right">
        <div className="flex flex-col items-end gap-0.5">
          {editor ? (
            <CostInput
              // A saved cost reloads the row; the new value remounts the input.
              key={`${item.itemId}:${item.unitCost}`}
              label={t`Unit cost for ${item.readableId}`}
              value={item.unitCost}
              formatOptions={INPUT_FORMAT.rate(
                company.baseCurrencyCode,
                currencyDecimals
              )}
              onCommit={(value) => editor.submit(String(value))}
            />
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="tabular-nums">
                  <Money value={item.unitCost} currency={baseCurrency} rate />
                </span>
              </TooltipTrigger>
              <TooltipContent>{readOnlyNote}</TooltipContent>
            </Tooltip>
          )}
          {item.costOverridden && (
            <HStack
              spacing={1}
              className="whitespace-nowrap text-xs text-muted-foreground"
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="tabular-nums">
                    <Trans>
                      Calculated{" "}
                      <Money
                        value={item.layerUnitCost ?? 0}
                        currency={baseCurrency}
                        rate
                      />
                    </Trans>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{layerCostNote}</TooltipContent>
              </Tooltip>
              {editor && (
                <>
                  <span aria-hidden>·</span>
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto text-xs text-muted-foreground hover:text-foreground"
                    aria-label={t`Use the calculated cost for ${item.readableId}`}
                    isDisabled={editor.pending}
                    onClick={() => editor.submit("")}
                  >
                    <Trans>Reset</Trans>
                  </Button>
                </>
              )}
            </HStack>
          )}
        </div>
      </Td>
      <Td className="text-right tabular-nums">
        <Money value={item.value} currency={baseCurrency} />
      </Td>
    </Tr>
  );
}
