// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { partsPerUnitQuantity } from "@carbon/utils/items";
import { useLingui } from "@lingui/react/macro";
import Money from "~/components/Money";
import { useBaseCurrency } from "~/hooks/useCurrencyFormatter";
import { NumberControlled } from "./CurrencyNumber";

type PartsPerUnitProps = {
  /** The line's parts per unit; undefined when it has none. */
  value: number | undefined;
  /** The line's quantity now. Clearing the field keeps it, ready to edit. */
  quantity: number;
  /** The new pair, as the line stores it (`partsPerUnitQuantity`). */
  onChange: (line: {
    partsPerUnit: number | undefined;
    quantity: number;
  }) => void;
};

/** The Parts per unit field of a bill of materials line. While it has a value,
 *  the line's quantity is 1 / partsPerUnit and its Quantity field is read-only. */
export function PartsPerUnit({ value, quantity, onChange }: PartsPerUnitProps) {
  const { t } = useLingui();
  return (
    <NumberControlled
      name="partsPerUnit"
      label={t`Parts per unit`}
      helperText={t`How many parts one unit of this item makes. Leave empty to enter a quantity.`}
      value={value ?? Number.NaN}
      minValue={1}
      // A whole count of parts, not a quantity: it steps by one part.
      step={1}
      onChange={(next) =>
        onChange(partsPerUnitQuantity({ quantity, partsPerUnit: next }))
      }
    />
  );
}

type CostPerPartProps = {
  /** The cost of one unit of the material, in the base currency. */
  unitCost: number;
  partsPerUnit: number | undefined;
};

/** The material cost of one part: unit cost / parts per unit. A per-unit cost,
 *  so it shows with the rate kind, to the storage scale. */
export function CostPerPart({ unitCost, partsPerUnit }: CostPerPartProps) {
  const { t } = useLingui();
  const baseCurrency = useBaseCurrency();
  const { partsPerUnit: parts } = partsPerUnitQuantity({
    quantity: 0,
    partsPerUnit
  });
  if (parts === undefined || !unitCost) return null;
  return (
    <p className="flex justify-between gap-2 text-xs text-muted-foreground">
      <span>{t`Cost per part`}</span>
      <Money value={unitCost / parts} currency={baseCurrency} rate />
    </p>
  );
}
