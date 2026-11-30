// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Closing a rental agreement against the live database: a rental document
// still open refuses the close and names the document.

import { postRentalAgreement } from "~/modules/sales/sales.service";
import { invokePosting, invokeCreate } from "~/modules/shared/shared.service";
import { handlesOf } from "../../../helpers/handles";
import { createRental } from "../../../helpers/rental";
import { expect, test } from "../../../helpers/test";
test("an open rental receipt refuses the agreement's close", async ({ db }) => {
  const rental = await createRental(db);
  await db
    .updateTable("rentalAgreementLine")
    .set({ status: "On Rent", deliveredAt: "2026-09-01" })
    .where("id", "=", rental.lineIds[0]!)
    .where("companyId", "=", rental.companyId)
    .execute();
  const receipt = await invokeCreate(handlesOf(rental.ctx), {
    type: "receiptFromRentalAgreement",
    rentalAgreementId: rental.agreementId
  });
  expect(receipt.error).toBeNull();

  const result = await invokePosting(
    handlesOf(rental.ctx),
    "post-rental-agreement",
    {
      type: "close",
      rentalAgreementId: rental.agreementId
    },
    postRentalAgreement
  );
  expect(result.error?.message).toContain("Receipt RCV-");
  expect(result.error?.message).toContain("is still open");
});
