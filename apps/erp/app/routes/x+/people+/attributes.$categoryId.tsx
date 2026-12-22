// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { attributeCategoryValidator } from "~/modules/people/people.models";
import { updateAttributeCategory } from "~/modules/people/people.service";
import { AttributeCategoryForm } from "~/modules/people/ui/Attributes";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.People.Attributes.View);

  const { categoryId } = params;
  if (!categoryId) throw notFound("Invalid categoryId");

  const attributeCategory = await api.people.getAttributeCategory({
    id: categoryId
  });
  if (attributeCategory.error) {
    throw redirect(
      path.to.attributes,
      await flash(
        request,
        error(attributeCategory.error, "Failed to fetch attribute category")
      )
    );
  }

  return { attributeCategory: attributeCategory.data };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.People.Attributes.Edit
  );

  const validation = await validator(attributeCategoryValidator).validate(
    await request.formData()
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, name, emoji, isPublic } = validation.data;
  if (!id) throw new Error("ID is was not found");

  const updateCategory = await updateAttributeCategory(client, {
    id,
    name,
    emoji,
    public: isPublic,
    updatedBy: userId
  });
  if (updateCategory.error) {
    throw redirect(
      path.to.attributes,
      await flash(
        request,
        error(updateCategory.error, "Failed to update attribute category")
      )
    );
  }

  throw redirect(
    path.to.attributes,
    await flash(request, success("Updated attribute category "))
  );
}

export default function EditAttributeCategoryRoute() {
  const { attributeCategory } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.attributes);

  const initialValues = {
    id: attributeCategory?.id,
    name: attributeCategory?.name ?? "",
    emoji: attributeCategory?.emoji ?? "",
    isPublic: attributeCategory?.public ?? false
  };

  return (
    <AttributeCategoryForm
      key={initialValues.id}
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
