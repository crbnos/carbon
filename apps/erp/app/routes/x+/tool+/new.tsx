// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { NewRecordPage } from "~/components/NewRecordPage";
import { toolValidator } from "~/modules/items/items.models";
import { insertTypedItem } from "~/modules/items/items.service";
import { ToolForm } from "~/modules/items/ui/Tools";
import { getDatabaseClient } from "~/services/database.server";
import { setCustomFields } from "~/utils/form";
import type { Handle } from "~/utils/handle";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const meta = newRecordMeta("Tool");

export const handle: Handle = {
  breadcrumb: msg`Tools`,
  to: path.to.tools
};

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Tools.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(toolValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const createTool = await insertTypedItem(
    client,
    getDatabaseClient(),
    "Tool",
    {
      ...validation.data,
      companyId,
      customFields: setCustomFields(formData, { isCreate: true }),
      createdBy: userId
    }
  );
  if (createTool.error) {
    return modal
      ? data(
          createTool,
          await flash(request, error(createTool.error, "Failed to insert tool"))
        )
      : redirect(
          path.to.tools,
          await flash(request, error(createTool.error, "Failed to insert tool"))
        );
  }

  const itemId = createTool.data?.id;
  if (!itemId) throw new Error("Tool ID not found");

  return modal
    ? data(createTool, { status: 201 })
    : redirect(path.to.tool(itemId));
}

export default function ToolsNewRoute() {
  const initialValues = {
    id: "",
    revision: "0",
    name: "",
    description: "",
    replenishmentSystem: "Buy" as const,
    // Tools are kept in stock and checked out, not bought per order.
    defaultMethodType: "Pull from Inventory" as const,
    itemTrackingType: "Inventory" as "Inventory",
    unitOfMeasureCode: "EA",
    unitCost: 0,
    active: true,
    shelfLifeCalculateFromBom: false,
    tags: []
  };

  return (
    <NewRecordPage>
      <ToolForm initialValues={initialValues} />
    </NewRecordPage>
  );
}
