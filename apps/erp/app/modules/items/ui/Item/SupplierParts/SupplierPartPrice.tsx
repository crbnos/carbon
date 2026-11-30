// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import Money from "~/components/Money";
import { useUser } from "~/hooks";

/**
 * A supplier part's price as the supplier quoted it: in the part's own
 * currency (NULL = the company's base currency). A price is a rate, not a
 * settlement amount, so it keeps its sub-cent digits.
 */
const SupplierPartPrice = ({
  price,
  currencyCode
}: {
  price: number | null | undefined;
  currencyCode: string | null | undefined;
}) => {
  const { company } = useUser();
  if (price === null || price === undefined) return null;
  return (
    <>
      <Money
        value={price}
        currency={currencyCode ?? company.baseCurrencyCode}
        rate
      />
    </>
  );
};

export default SupplierPartPrice;
