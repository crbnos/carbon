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
import { materialValidator } from "~/modules/items/items.models";
import { insertMaterial, planNewMaterial } from "~/modules/items/items.service";
import { MaterialForm } from "~/modules/items/ui/Materials";
import { getDatabaseClient } from "~/services/database.server";
import { setCustomFields } from "~/utils/form";
import type { Handle } from "~/utils/handle";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const meta = newRecordMeta("Material");

export const handle: Handle = {
  breadcrumb: msg`Materials`,
  to: path.to.materials
};

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Materials.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(materialValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const material = {
    ...validation.data,
    companyId,
    customFields: setCustomFields(formData, { isCreate: true }),
    createdBy: userId
  };
  // With generated material IDs the derived ID and name replace the form's.
  const plan = await planNewMaterial(client, material);
  const createMaterial = plan.error
    ? plan
    : await insertMaterial(client, getDatabaseClient(), material, {
        readableId: plan.data.generated?.readableId ?? material.id,
        name: plan.data.generated?.name ?? material.name,
        properties: plan.data.properties
      });
  if (createMaterial.error) {
    return modal
      ? data(
          createMaterial,
          await flash(
            request,
            error(createMaterial.error, "Failed to insert material")
          )
        )
      : redirect(
          path.to.materials,
          await flash(
            request,
            error(createMaterial.error, "Failed to insert material")
          )
        );
  }

  const itemId = createMaterial.data?.id;
  if (!itemId) throw new Error("Material ID not found");

  return modal
    ? data(createMaterial, { status: 201 })
    : redirect(path.to.material(itemId));
}

export default function MaterialsNewRoute() {
  const initialValues = {
    id: "",
    name: "",
    description: "",
    materialFormId: "",
    materialSubstanceId: "",
    replenishmentSystem: "Buy" as const,
    defaultMethodType: "Pull from Inventory" as const,
    itemTrackingType: "Inventory" as "Inventory",
    unitOfMeasureCode: "EA",
    unitCost: 0,
    active: true,
    shelfLifeCalculateFromBom: false
  };

  return (
    <NewRecordPage>
      <MaterialForm initialValues={initialValues} />
    </NewRecordPage>
  );
}
