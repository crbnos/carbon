// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { changeNoticeActionStatusValidator } from "~/modules/items/items.models";
import {
  requireChangeNoticeChildRoute,
  requireEditableChangeNoticeRoute,
  updateChangeNoticeActionStatus
} from "~/modules/items/items.service";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.ChangeNotices.Edit
  );

  const changeNoticeId = params.id;
  if (!changeNoticeId) throw new Error("Could not find id");

  const locked = await requireEditableChangeNoticeRoute(request, {
    client,
    changeNoticeId,
    companyId,
    scope: "workflow"
  });
  if (locked) return locked;

  const formData = await request.formData();
  const validation = await validator(
    changeNoticeActionStatusValidator
  ).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, status } = validation.data;
  if (id !== params.actionId) {
    return data(
      { success: false },
      await flash(request, error(null, "Invalid action ID"))
    );
  }

  const owned = await requireChangeNoticeChildRoute(request, {
    client,
    table: "changeOrderActionTask",
    id,
    changeNoticeId,
    companyId
  });
  if (owned) return owned;

  const update = await updateChangeNoticeActionStatus(client, {
    id,
    companyId,
    status,
    userId
  });

  if (update.error) {
    return data(
      { success: false },
      await flash(request, error(update.error, "Failed to update status"))
    );
  }

  return { success: true };
}
