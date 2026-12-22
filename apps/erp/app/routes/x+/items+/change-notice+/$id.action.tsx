// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  requireEditableChangeNoticeRoute,
  setChangeNoticeActionTasks
} from "~/modules/items/items.service";

/**
 * Reconcile a change notice's action tasks to the set chosen in the sidebar's
 * "Required Actions" multiselect (mirrors Quality's requiredActionIds field):
 * selected templates are instantiated, deselected ones removed.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.ChangeNotices.Edit
  );

  const { id } = params;
  if (!id) throw new Error("id not found");
  const locked = await requireEditableChangeNoticeRoute(request, {
    client,
    changeNoticeId: params.id,
    companyId,
    scope: "workflow"
  });
  if (locked) return locked;

  const formData = await request.formData();
  const requiredActionIds = String(formData.get("actionIds") ?? "")
    .split(",")
    .filter(Boolean);

  const result = await setChangeNoticeActionTasks(client, {
    changeNoticeId: id,
    requiredActionIds,
    companyId,
    userId
  });

  if (result.error) {
    return data(
      { success: false },
      await flash(request, error(result.error, "Failed to update actions"))
    );
  }

  return { success: true };
}
