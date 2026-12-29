// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { nanoid } from "nanoid";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { quoteLineAdditionalChargesValidator } from "~/modules/sales/sales.models";
import { upsertQuoteLineAdditionalCharges } from "~/modules/sales/sales.service";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);

  const { client, userId } = await authorize(
    request,
    Permissions.Sales.Quotes.Edit
  );

  const { lineId } = params;
  if (!lineId) throw new Error("Could not find lineId");

  const formData = await request.formData();
  const additionalCharges = JSON.parse(
    (formData.get("additionalCharges") ?? "{}") as string
  );
  if (!additionalCharges)
    return data(
      {
        data: null,
        errors: { additionalCharges: "Additional charges are required" }
      },
      { status: 400 }
    );

  const parsedCharges =
    quoteLineAdditionalChargesValidator.safeParse(additionalCharges);
  if (parsedCharges.success === false) {
    return data(
      { data: null, errors: parsedCharges.error.issues?.[0].message },
      { status: 400 }
    );
  }

  const id = nanoid();
  const { error } = await upsertQuoteLineAdditionalCharges(client, lineId, {
    additionalCharges: {
      ...parsedCharges.data,
      [id]: {
        description: "Additional Charges",
        amounts: {},
        taxable: true
      }
    },
    updatedBy: userId
  });

  if (error) {
    return data(
      { data: null, errors: { form: error.message } },
      { status: 400 }
    );
  }

  return { data: { id }, error: null };
}
