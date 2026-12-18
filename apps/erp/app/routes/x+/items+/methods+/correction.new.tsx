// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { methodCorrectionValidator } from "~/modules/items/items.models";
import {
  methodCorrectionEditRefusal,
  upsertMethodCorrection
} from "~/modules/items/items.service";
import { SERVICE_RULE_ERROR_CODE } from "~/utils/supabase";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    anyOf(ITEM_PAGES, "Create")
  );

  const validation = await validator(methodCorrectionValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, ...correction } = validation.data;

  const refusal = await methodCorrectionEditRefusal(
    client,
    correction.makeMethodId,
    companyId
  );
  if (refusal) {
    return validationError({ fieldErrors: { name: refusal } });
  }

  const created = await upsertMethodCorrection(client, {
    ...correction,
    companyId,
    createdBy: userId
  });
  // A refused operation to go back to is the picker's error.
  if (created.error?.code === SERVICE_RULE_ERROR_CODE) {
    return validationError({
      fieldErrors: { targetMethodOperationId: created.error.message }
    });
  }
  if (created.error) {
    return data(
      { id: null },
      await flash(request, error(created.error, "Failed to create correction"))
    );
  }

  return data(
    { id: created.data.id },
    await flash(request, success("Correction created"))
  );
}
