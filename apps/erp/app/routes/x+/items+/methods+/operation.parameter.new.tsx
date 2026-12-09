// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { operationParameterValidator } from "~/modules/shared/shared.models";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  const validation = await validator(operationParameterValidator).validate(
    formData
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const { api } = await authorize(request);
  const result = await api.items.createMethodOperationParameter({
    ...validation.data
  });
  if (result.error) {
    return data(
      { id: null },
      await flash(request, error(null, result.error.message))
    );
  }

  const notice =
    "notice" in result.data ? String(result.data.notice) : undefined;
  const response = { id: result.data.id };
  if (notice) {
    return data(response, await flash(request, success(notice)));
  }
  return response;
}
