// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { operationParameterValidator } from "~/modules/shared/shared.models";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api } = await authorize(request);

  const formData = await request.formData();
  const validation = await validator(operationParameterValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const insert = await api.sales.createQuoteOperationParameter(validation.data);
  if (insert.error) {
    return data(
      {
        id: null
      },
      await flash(
        request,
        error(insert.error, "Failed to insert quote operation parameter")
      )
    );
  }

  const quoteOperationParameterId = insert.data?.id;
  if (!quoteOperationParameterId) {
    return data(
      {
        id: null
      },
      await flash(
        request,
        error(insert.error, "Failed to insert quote operation parameter")
      )
    );
  }

  return { id: quoteOperationParameterId };
}
