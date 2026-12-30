// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { CutoverFixedAsset } from "@carbon/database/accounting-cutover-reads";
import { round, sumDecimals } from "@carbon/database/precision";
import { useAction } from "@carbon/query";
import {
  NumberField,
  NumberInput,
  Table,
  Tbody,
  Td,
  Tfoot,
  Th,
  Thead,
  Tr
} from "@carbon/react";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import { Link } from "react-router";
import Money from "~/components/Money";
import {
  useCurrencyDecimals,
  usePermissions,
  useUser,
  useBaseCurrency
} from "~/hooks";
import { accountingActivationGate } from "~/modules/accounting/accounting.models";
import FixedAssetStatus from "~/modules/accounting/ui/FixedAssets/FixedAssetStatus";
import { path } from "~/utils/path";
import { activationStepPath } from "./ActivationSteps";

/**
 * Per asset acquired before the cutover, its cost and its accumulated
 * depreciation at the cutover. No depreciation run happens before the
 * cutover, so the accumulated depreciation is entered here.
 */
export default function FixedAssetDepreciationTable({
  assets,
  cutoverDate
}: {
  assets: CutoverFixedAsset[];
  /** The wizard's cutover date, which a save is made against. */
  cutoverDate: string;
}) {
  const baseCurrency = useBaseCurrency();
  const totalCost = round(sumDecimals(assets.map((asset) => asset.cost)));
  const totalDepreciation = round(
    sumDecimals(assets.map((asset) => asset.accumulatedDepreciation))
  );

  return (
    <Table>
      <Thead>
        <Tr>
          <Th className="whitespace-nowrap">
            <Trans>Asset</Trans>
          </Th>
          <Th className="whitespace-nowrap">
            <Trans>Status</Trans>
          </Th>
          <Th className="whitespace-nowrap text-right">
            <Trans>Cost</Trans>
          </Th>
          <Th className="w-48 whitespace-nowrap text-right">
            <Trans>Accumulated Depreciation</Trans>
          </Th>
          <Th className="whitespace-nowrap text-right">
            <Trans>Net Book Value</Trans>
          </Th>
        </Tr>
      </Thead>
      <Tbody>
        {assets.length === 0 ? (
          <Tr>
            <Td colSpan={5} className="text-center text-muted-foreground">
              <Trans>
                No fixed asset was acquired before the cutover date.
              </Trans>
            </Td>
          </Tr>
        ) : (
          assets.map((asset) => (
            <FixedAssetDepreciationRow
              key={asset.id}
              asset={asset}
              cutoverDate={cutoverDate}
            />
          ))
        )}
      </Tbody>
      <Tfoot>
        <Tr>
          <Th colSpan={2}>
            <Trans>Total</Trans>
          </Th>
          <Th className="text-right tabular-nums">
            <Money value={totalCost} currency={baseCurrency} />
          </Th>
          <Th className="text-right tabular-nums">
            <Money value={totalDepreciation} currency={baseCurrency} />
          </Th>
          <Th className="text-right tabular-nums">
            <Money
              value={round(sumDecimals([totalCost, -totalDepreciation]))}
              currency={baseCurrency}
            />
          </Th>
        </Tr>
      </Tfoot>
    </Table>
  );
}

function FixedAssetDepreciationRow({
  asset,
  cutoverDate
}: {
  asset: CutoverFixedAsset;
  cutoverDate: string;
}) {
  const { t } = useLingui();
  const baseCurrency = useBaseCurrency();
  const { company } = useUser();
  const currencyDecimals = useCurrencyDecimals(company.baseCurrencyCode);
  const permissions = usePermissions();
  // Errors arrive as a flash toast from the route action.
  const save = useAction();

  return (
    <Tr>
      <Td>
        <div className="flex flex-col">
          <Link
            to={path.to.fixedAsset(asset.id)}
            className="font-medium text-primary hover:underline"
          >
            {asset.fixedAssetId}
          </Link>
          <span className="text-xs text-muted-foreground">{asset.name}</span>
        </div>
      </Td>
      <Td>
        <FixedAssetStatus
          status={
            asset.status as ComponentProps<typeof FixedAssetStatus>["status"]
          }
        />
      </Td>
      <Td className="text-right tabular-nums">
        <Money value={asset.cost} currency={baseCurrency} />
      </Td>
      <Td className="text-right">
        <NumberField
          // A saved value reloads the row; the new value remounts the input.
          key={`${asset.id}:${asset.accumulatedDepreciation}`}
          aria-label={t`Accumulated depreciation for ${asset.fixedAssetId}`}
          defaultValue={asset.accumulatedDepreciation}
          minValue={0}
          maxValue={asset.cost}
          step={INPUT_STEP.money(currencyDecimals)}
          formatOptions={INPUT_FORMAT.money(
            company.baseCurrencyCode,
            currencyDecimals
          )}
          // A disposal after the cutover cleared what it found.
          isDisabled={
            !permissions.has(accountingActivationGate("Edit")) ||
            save.isPending ||
            asset.status === "Disposed"
          }
          onChange={(value) => {
            if (
              !Number.isFinite(value) ||
              value === asset.accumulatedDepreciation
            ) {
              return;
            }
            save.submit(
              {
                intent: "save-asset",
                fixedAssetId: asset.id,
                accumulatedDepreciation: String(value)
              },
              {
                method: "post",
                action: activationStepPath("fixed-assets", cutoverDate)
              }
            );
          }}
        >
          <NumberInput size="sm" className="h-7 text-right tabular-nums" />
        </NumberField>
      </Td>
      <Td className="text-right tabular-nums">
        <Money
          value={round(
            sumDecimals([asset.cost, -asset.accumulatedDepreciation])
          )}
          currency={baseCurrency}
        />
      </Td>
    </Tr>
  );
}
