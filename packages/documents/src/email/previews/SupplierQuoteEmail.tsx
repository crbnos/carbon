// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import SupplierQuoteEmail from "../SupplierQuoteEmail";

export default function Preview() {
  return (
    <SupplierQuoteEmail
      company={{ name: "Acme Manufacturing", logoLightIcon: null }}
      quoteId="SQ000042"
      greeting="Hi Jordan,"
      message={
        "Please provide pricing and lead times for these parts.\nCan you respond by Friday?"
      }
      url="https://example.com/share/supplier-quote/sample"
      signature={"Thanks,\nSam Lee\nAcme Manufacturing"}
    />
  );
}
