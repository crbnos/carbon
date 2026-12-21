// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { methodCorrectionValidator } from "~/modules/items/items.models";
import { correctionFormField } from "~/modules/items/items.utils";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { id } = params;
  if (!id) throw new Error("Could not find id");
  const { api } = await authorize(request);

  const validation = await validator(methodCorrectionValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  // The commit refuses a correction that is not on the form's make method,
  // so a released method's correction is never changed by naming a draft.
  const { id: _id, ...correction } = validation.data;
  const updated = await api.items.upsertMethodCorrection({ ...correction, id });
  if (updated.error) {
    // A refused name or operation to go back to is that field's error.
    const details = updated.error.details;
    const field = correctionFormField(
      details && "refusals" in details
        ? (details.refusals as Parameters<typeof correctionFormField>[0])
        : []
    );
    return field
      ? validationError({ fieldErrors: { [field]: updated.error.message } })
      : data(
          { id: null },
          await flash(
            request,
            error(null, updated.error.message ?? "Failed to update correction")
          )
        );
  }

  return data({ id }, await flash(request, success("Correction updated")));
}
