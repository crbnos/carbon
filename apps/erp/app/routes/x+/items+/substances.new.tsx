// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { materialSubstanceValidator } from "~/modules/items/items.models";
import { upsertMaterialSubstance } from "~/modules/items/items.service";
import { MaterialSubstanceForm } from "~/modules/items/ui/MaterialSubstances";
import { setCustomFields } from "~/utils/form";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Parts.Substances.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Substances.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") == "modal";

  const validation = await validator(materialSubstanceValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertMaterialSubstance = await upsertMaterialSubstance(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertMaterialSubstance.error) {
    return data(
      {},
      await flash(
        request,
        error(
          insertMaterialSubstance.error,
          "Failed to insert material substance"
        )
      )
    );
  }

  const materialSubstanceId = insertMaterialSubstance.data?.id;
  if (!materialSubstanceId) {
    return data(
      {},
      await flash(request, error(null, "Failed to insert material substance"))
    );
  }

  return modal
    ? data(insertMaterialSubstance, { status: 201 })
    : redirect(
        `${path.to.materialSubstances}?${getParams(request)}`,
        await flash(request, success("Part group created"))
      );
}

export default function NewMaterialSubstancesRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: "",
    code: "",
    description: ""
  };

  return (
    <MaterialSubstanceForm
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
