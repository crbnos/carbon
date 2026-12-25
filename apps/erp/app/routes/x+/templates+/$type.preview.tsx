// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { DOCUMENT_PDFS } from "@carbon/documents/pdf";
import {
  CURRENT_TEMPLATE_FORMAT_VERSION,
  collectSectionIds,
  documentDefinition,
  isFigureProblem,
  validateTemplateText,
  withoutDocumentValues
} from "@carbon/documents/template";
import { validationError, validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { labelSizes } from "@carbon/utils/labels";
import type { ActionFunctionArgs } from "react-router";
import { templatePreviewProps } from "~/modules/settings/document-edit.pdf";
import { documentTemplatePreviewValidator } from "~/modules/settings/settings.models";
import { resolveSections } from "~/modules/settings/settings.service";
import { renderTemplatePdf, requireTemplateType } from "./shared.server";

const logger = getLogger("erp", "settings", "templates");

/**
 * Renders a sample of the document with the draft block layout, server-side.
 * Keeps @react-pdf/renderer off the client entirely (it relies on Node's
 * Buffer/streams) and guarantees the preview matches the real PDF route.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.DocumentTemplates.View
  );
  const documentType = requireTemplateType(params);

  const validation = await validator(documentTemplatePreviewValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    logger.warning("Rejected a template preview draft", {
      companyId,
      documentType,
      fieldErrors: validation.error.fieldErrors
    });
    return validationError(validation.error);
  }
  const { theme, headerConfig, labelSizeId } = validation.data;
  const blocks = withoutDocumentValues(validation.data.blocks);
  // A template has no values of its own: they belong to one record's edits.
  const settings = { ...validation.data.settings, valueEdits: undefined };

  const figureProblems = validateTemplateText({
    documentType,
    blocks,
    settings
  }).filter(isFigureProblem);
  if (figureProblems.length > 0) {
    return new Response(figureProblems.map((p) => p.message).join("\n"), {
      status: 400
    });
  }

  const headerSectionId = validation.data.headerSectionId || null;
  const footerSectionId = validation.data.footerSectionId || null;

  const sections = await resolveSections(
    client,
    companyId,
    collectSectionIds({ blocks, headerSectionId, footerSectionId })
  );

  // Apply the live (unsaved) header config draft so logo/header edits show in
  // the preview instantly, without waiting for a Save + revalidation.
  if (headerConfig && headerSectionId && sections[headerSectionId]) {
    sections[headerSectionId] = {
      ...sections[headerSectionId],
      config: {
        ...sections[headerSectionId].config,
        ...headerConfig
      }
    };
  }

  const { Component } = DOCUMENT_PDFS[documentType];
  const baseProps = await templatePreviewProps(request, client, {
    companyId,
    documentType,
    previewId: validation.data.previewId || null,
    formats: settings.formats
  });

  // Tracking-label preview: render against the picked stock (the layout scales
  // to any size). Overrides the sample's fixed size.
  if (documentDefinition(documentType).printsOnLabelStock) {
    const size = labelSizes.find((s) => s.id === labelSizeId);
    if (size) baseProps.labelSize = size;
  }

  const body = await renderTemplatePdf(
    <Component
      {...baseProps}
      template={{
        formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
        documentType,
        blocks,
        theme,
        settings,
        headerSectionId,
        footerSectionId
      }}
      sections={sections}
    />,
    settings.fontFamily
  );

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: { "Content-Type": "application/pdf" }
  });
}
