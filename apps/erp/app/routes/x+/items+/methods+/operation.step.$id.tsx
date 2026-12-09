// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { operationStepValidator } from "~/modules/shared/shared.models";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { id } = params;
  if (!id) {
    return { success: false, message: "Invalid operation step id" };
  }

  const formData = await request.formData();
  const validation = await validator(operationStepValidator).validate(formData);
  if (validation.error) {
    return { success: false, message: "Invalid form data" };
  }

  const { api } = await authorize(request);
  const result = await api.items.updateMethodOperationStep({
    ...validation.data,
    id,
    minValue: validation.data.minValue ?? null,
    maxValue: validation.data.maxValue ?? null
  });
  if (result.error) {
    return data(
      { id: null },
      await flash(request, error(null, result.error.message))
    );
  }

  const notice =
    "notice" in result.data ? String(result.data.notice) : undefined;
  return data(
    { id: result.data.id },
    await flash(request, success(notice ?? "Method operation step updated"))
  );
}
