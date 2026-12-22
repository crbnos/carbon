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
import { consumableValidator } from "~/modules/items/items.models";
import { insertTypedItem } from "~/modules/items/items.service";
import { ConsumableForm } from "~/modules/items/ui/Consumables";
import { getDatabaseClient } from "~/services/database.server";
import { setCustomFields } from "~/utils/form";
import type { Handle } from "~/utils/handle";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const meta = newRecordMeta("Consumable");

export const handle: Handle = {
  breadcrumb: msg`Consumables`,
  to: path.to.consumables
};

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Consumables.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(consumableValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const createConsumable = await insertTypedItem(
    client,
    getDatabaseClient(),
    "Consumable",
    {
      ...validation.data,
      companyId,
      customFields: setCustomFields(formData, { isCreate: true }),
      createdBy: userId
    }
  );
  if (createConsumable.error) {
    return modal
      ? data(
          createConsumable,
          await flash(
            request,
            error(createConsumable.error, "Failed to insert consumable")
          )
        )
      : redirect(
          path.to.consumables,
          await flash(
            request,
            error(createConsumable.error, "Failed to insert consumable")
          )
        );
  }

  const itemId = createConsumable.data?.id;
  if (!itemId) throw new Error("Consumable ID not found");

  return modal
    ? data(createConsumable, { status: 201 })
    : redirect(path.to.consumable(itemId));
}

export default function ConsumablesNewRoute() {
  const initialValues = {
    id: "",
    name: "",
    description: "",
    itemTrackingType: "Non-Inventory" as "Non-Inventory",
    replenishmentSystem: "Buy" as const,
    defaultMethodType: "Purchase to Order" as const,
    unitOfMeasureCode: "EA",
    unitCost: 0,
    active: true,
    shelfLifeCalculateFromBom: false,
    tags: []
  };

  return (
    <NewRecordPage>
      <ConsumableForm initialValues={initialValues} />
    </NewRecordPage>
  );
}
