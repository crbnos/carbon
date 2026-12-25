// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { DOCUMENT_PDFS } from "@carbon/documents/pdf";
import { collectValues, resolveTemplate } from "@carbon/documents/template";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  draftFormats,
  templatePreviewProps
} from "~/modules/settings/document-edit.pdf";
import { renderTemplatePdf, requireTemplateType } from "./shared.server";

const logger = getLogger("erp", "templates", "values");

/**
 * The values a template preview prints, which a click on it reads. Only a render
 * holds them, because a table row's variables are built as it prints. It prints
 * every block, so a block the user shows later has its values, the default words,
 * because the draft's words do not change a value, and the draft's formats, which
 * do.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.DocumentTemplates.View
  );
  const documentType = requireTemplateType(params);
  const previewId = new URL(request.url).searchParams.get("previewId");
  const template = resolveTemplate(documentType, null);
  const { Component } = DOCUMENT_PDFS[documentType];
  const { collector, collected } = collectValues();

  const props = await templatePreviewProps(request, client, {
    companyId,
    documentType,
    previewId,
    formats: draftFormats(request)
  });
  try {
    await renderTemplatePdf(
      <Component
        {...props}
        template={{
          ...template,
          blocks: template.blocks.map((block) => ({ ...block, visible: true }))
        }}
        valueCollector={collector}
      />,
      template.settings.fontFamily
    );
  } catch (error) {
    logger.error("Failed to read the preview's values", {
      companyId,
      documentType,
      previewId,
      error
    });
    throw new Response("The preview's values could not be read.", {
      status: 500
    });
  }
  return data({ data: collected });
}
