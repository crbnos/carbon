// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { methodCorrectionTriggerValidator } from "~/modules/items/items.models";

/** Maps one step result to a correction, or clears the mapping. */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api } = await authorize(request);

  const validation = await validator(methodCorrectionTriggerValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const result = await api.items.setMethodCorrectionTrigger(validation.data);
  if (result.error) {
    return data(
      { success: false },
      await flash(
        request,
        error(null, result.error.message ?? "Failed to map result")
      )
    );
  }

  return data(
    { success: true },
    await flash(
      request,
      success(
        validation.data.methodCorrectionId
          ? "Result mapped to the correction"
          : "Result mapping removed"
      )
    )
  );
}
