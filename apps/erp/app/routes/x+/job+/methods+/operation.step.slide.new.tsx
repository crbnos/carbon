// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { operationStepSlideValidator } from "~/modules/shared/shared.models";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);

  // Same route handles create (no `id`) and update (`id` present). Gate each branch on the
  // matching permission so a create-only user can't edit an existing slide by passing an `id`.
  const formData = await request.formData();
  const isUpdate = Boolean(formData.get("id"));
  const { api } = await authorize(
    request,
    isUpdate ? { "production.jobs": "Edit" } : { "production.jobs": "Create" }
  );

  const validation = await validator(operationStepSlideValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  // Same route handles create (upload) and edit (caption/size/annotations): an `id` means
  // update the existing slide, otherwise insert. A field left out is not sent, so a
  // caption-only save never wipes size/annotations. The slide's content is imagePath
  // (image slide) XOR modelUploadId (3D model slide).
  const slide = Object.fromEntries(
    Object.entries(validation.data).filter(([, value]) => value !== undefined)
  ) as typeof validation.data;
  const upsert = slide.id
    ? await api.production.updateJobOperationStepSlide({
        ...slide,
        id: slide.id
      })
    : await api.production.createJobOperationStepSlide(slide);
  if (upsert.error) {
    return data(
      { id: null },
      await flash(
        request,
        error(upsert.error, "Failed to save job operation step slide")
      )
    );
  }

  return { id: upsert.data.id };
}
