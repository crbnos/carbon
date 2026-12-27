// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getMethodValidator } from "~/modules/sales/sales.models";
import {
  upsertMakeMethodFromQuoteLine,
  upsertMakeMethodFromQuoteMethod
} from "~/modules/sales/sales.service";
import { getDatabaseClient } from "~/services/database.server";
import { path, requestReferrer } from "~/utils/path";

// A refusal says why (a version a commit could not change); a failure does not.
function saveError(error: { message: string; category?: string } | null) {
  if (!error) return null;
  return error.category && error.category !== "internal"
    ? error.message
    : "Failed to save quote method to make method";
}

export async function action({ request }: ActionFunctionArgs) {
  const { companyId, userId } = await authorize(
    request,
    Permissions.Sales.Quotes.Edit
  );

  const formData = await request.formData();
  const type = formData.get("type") as string;

  const serviceRole = getCarbonServiceRole();

  if (type === "item") {
    const validation = await validator(getMethodValidator).validate(formData);
    if (validation.error) {
      return validationError(validation.error);
    }

    const [quoteId, quoteLineId] = validation.data.sourceId.split(":");
    const itemId = validation.data.targetId;

    const lineMethod = await upsertMakeMethodFromQuoteLine(
      serviceRole,
      getDatabaseClient(),
      {
        quoteId,
        quoteLineId,
        itemId,
        companyId,
        userId,
        parts: {
          billOfMaterial: validation.data.billOfMaterial,
          billOfProcess: validation.data.billOfProcess,
          parameters: validation.data.parameters,
          tools: validation.data.tools,
          steps: validation.data.steps,
          workInstructions: validation.data.workInstructions
        }
      }
    );

    return { error: saveError(lineMethod.error) };
  }

  if (type === "method") {
    const validation = await validator(getMethodValidator).validate(formData);
    if (validation.error) {
      return validationError(validation.error);
    }

    const makeMethod = await upsertMakeMethodFromQuoteMethod(
      serviceRole,
      getDatabaseClient(),
      {
        ...validation.data,
        companyId,
        userId,
        parts: {
          billOfMaterial: validation.data.billOfMaterial,
          billOfProcess: validation.data.billOfProcess,
          parameters: validation.data.parameters,
          tools: validation.data.tools,
          steps: validation.data.steps,
          workInstructions: validation.data.workInstructions
        }
      }
    );

    if (makeMethod.error) {
      return { error: saveError(makeMethod.error) };
    }

    throw redirect(requestReferrer(request) ?? path.to.quotes);
  }

  return data({ error: "Invalid type" }, { status: 400 });
}
