// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { useUrlParams } from "~/hooks";
import { contractorValidator } from "~/modules/resources/resources.models";
import { upsertContractor } from "~/modules/resources/resources.service";
import { ContractorForm } from "~/modules/resources/ui";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Resources.Abilities.Create
  );

  const formData = await request.formData();
  const validation = await validator(contractorValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  // @ts-expect-error TS2339 - TODO: fix type
  const { id, hoursPerWeek, abilities } = validation.data;

  const createContractor = await upsertContractor(client, {
    id,
    hoursPerWeek,
    abilities: abilities ?? [],
    customFields: setCustomFields(formData, { isCreate: true }),
    companyId,
    createdBy: userId
  });

  if (createContractor.error) {
    throw redirect(
      path.to.contractors,
      await flash(
        request,
        error(createContractor.error, "Failed to create contractor")
      )
    );
  }

  throw redirect(
    path.to.contractors,
    await flash(request, success("Contractor created"))
  );
}

export default function NewContractorRoute() {
  const [params] = useUrlParams();
  const initialValues = {
    id: params.get("id") ?? "",
    supplierId: params.get("supplierId") ?? "",
    hoursPerWeek: 0,
    abilities: [] as string[]
  };

  return <ContractorForm initialValues={initialValues} />;
}
