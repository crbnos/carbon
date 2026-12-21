// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { data } from "react-router";
import type { z } from "zod";
import { reportViewValidator } from "~/modules/accounting/accounting.models";
import {
  deleteReportView,
  upsertReportView
} from "~/modules/accounting/accounting.service";

/**
 * The action of a report that saves views: saves or deletes the view the
 * form names. `configValidator` is the shape of the report's own settings.
 */
export async function reportViewAction(
  request: Request,
  reportKey: string | undefined,
  configValidator: z.ZodType
) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Accounting.Reporting.View
  );

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "save-view") {
    const validation = await validator(reportViewValidator).validate(formData);
    if (validation.error) {
      return validationError(validation.error);
    }

    const { id, config, ...reportView } = validation.data;
    if (reportView.reportKey !== reportKey) {
      throw new Response("This view belongs to another report", {
        status: 400
      });
    }

    let parsedConfig: NonNullable<Json>;
    try {
      const result = configValidator.safeParse(JSON.parse(config));
      if (!result.success) throw result.error;
      parsedConfig = result.data as NonNullable<Json>;
    } catch (err) {
      return data(
        {},
        await flash(request, error(err, "Invalid view configuration"))
      );
    }

    const upsert = await upsertReportView(
      client,
      id
        ? {
            id,
            ...reportView,
            config: parsedConfig,
            companyId,
            updatedBy: userId
          }
        : {
            ...reportView,
            config: parsedConfig,
            companyId,
            createdBy: userId
          }
    );

    if (upsert.error) {
      return data(
        {},
        await flash(request, error(upsert.error, "Failed to save view"))
      );
    }

    return data(
      { id: upsert.data.id },
      await flash(request, success("View saved"))
    );
  }

  if (intent === "delete-view") {
    const id = formData.get("id");
    if (typeof id !== "string" || id.length === 0) {
      return data(
        {},
        await flash(request, error("Missing view id", "Failed to delete view"))
      );
    }

    const deletion = await deleteReportView(client, id, companyId);
    if (deletion.error) {
      return data(
        {},
        await flash(request, error(deletion.error, "Failed to delete view"))
      );
    }

    return data({}, await flash(request, success("View deleted")));
  }

  return data(
    {},
    await flash(request, error("Unknown intent", "Invalid request"))
  );
}
