// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import {
  documentDefinition,
  documentTemplateTypeSchema,
  getDocumentLabel,
  resolveTemplate,
  withBuiltInSections
} from "@carbon/documents/template";
import { toCompanyFormats } from "@carbon/documents/utils";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { DocumentTemplateEditor } from "~/components/DocumentTemplateEditor";
import { usePermissions } from "~/hooks";
import { listPreviewEntities } from "~/modules/settings/document-edit.pdf";
import { documentTemplateValidator } from "~/modules/settings/settings.models";
import {
  customFieldNames,
  DOCUMENT_TERMS_FIELD
} from "~/modules/settings/settings.utils";
import { getCustomFieldsSchemas } from "~/modules/shared/shared.service";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

const logger = getLogger("erp", "settings", "templates");

export const handle: Handle = {
  breadcrumb: (params: { type?: string }) => {
    const type = documentTemplateTypeSchema.safeParse(params.type);
    return type.success ? getDocumentLabel(type.data) : (params.type ?? "");
  }
};

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(request, {
    "settings.documentTemplates": "View"
  });

  const documentType = documentTemplateTypeSchema.parse(params.type);

  const [
    stored,
    sections,
    customFieldSchemas,
    previewEntities,
    terms,
    company,
    companySettings
  ] = await Promise.all([
    api.settings.getDocumentTemplate({ documentType }),
    api.settings.getDocumentSections({}),
    // Custom field definitions for this record type, to offer as insertable
    // blocks. The customField `table` matches the document type.
    getCustomFieldsSchemas(client, { companyId, table: documentType }),
    // Recent records to optionally preview against live data. The picker is
    // optional, so a failed read is logged and the editor opens without it.
    listPreviewEntities(client, companyId, documentType).catch((error) => {
      logger.error("Failed to load preview records", {
        companyId,
        documentType,
        error
      });
      return [];
    }),
    // Company terms setting — seeds the Terms block when it has no content.
    api.settings.getTerms({}),
    api.settings.getCompany({}),
    // The formats the template follows, and the label stock that seeds the
    // label-size preview picker.
    api.settings.getCompanySettings({})
  ]);
  if (companySettings.error) {
    throw new Error("The company's language and formats could not be read.");
  }

  const termsField = DOCUMENT_TERMS_FIELD[documentType];
  const termsSeed = termsField
    ? ((terms.data as Record<string, JSONContent> | null)?.[termsField] ??
      undefined)
    : undefined;

  const customFields = customFieldNames(
    customFieldSchemas.data ?? [],
    documentType
  );

  const { blocks, theme, settings, headerSectionId, footerSectionId } =
    resolveTemplate(
      documentType,
      (stored.data ?? null) as Parameters<typeof resolveTemplate>[1]
    );

  return {
    documentType,
    blocks,
    theme,
    settings,
    headerSectionId,
    footerSectionId,
    sections: withBuiltInSections(
      (sections.data ?? []) as {
        id: string;
        name: string;
        placement: "body" | "header" | "footer";
        content?: unknown;
        config?: unknown;
      }[]
    ).map((s) => ({
      id: s.id,
      name: s.name,
      placement: s.placement,
      content: (s as { content?: JSONContent }).content,
      config: (s as { config?: Record<string, unknown> }).config
    })),
    customFields,
    previewEntities,
    termsSeed,
    companyFormats: toCompanyFormats(companySettings.data),
    hasWatermark: Boolean(
      (company.data as { logoWatermark?: string | null } | null)?.logoWatermark
    ),
    initialLabelSizeId: documentDefinition(documentType).printsOnLabelStock
      ? ((companySettings.data as { productLabelSize?: string } | null)
          ?.productLabelSize ?? undefined)
      : undefined
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(documentTemplateValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.settings.saveDocumentTemplate(input.data);
}

export default function DocumentTemplateRoute() {
  const {
    documentType,
    blocks,
    theme,
    settings,
    headerSectionId,
    footerSectionId,
    sections,
    customFields,
    previewEntities,
    termsSeed,
    hasWatermark,
    companyFormats,
    initialLabelSizeId
  } = useLoaderData<typeof loader>();
  const permissions = usePermissions();

  return (
    <DocumentTemplateEditor
      key={documentType}
      documentType={documentType}
      actionPath={path.to.documentTemplate(documentType)}
      initialBlocks={blocks}
      initialTheme={theme}
      initialSettings={settings}
      initialHeaderSectionId={headerSectionId}
      initialFooterSectionId={footerSectionId}
      sections={sections}
      customFields={customFields}
      previewEntities={previewEntities}
      termsSeed={termsSeed as JSONContent | undefined}
      hasWatermark={hasWatermark}
      companyFormats={companyFormats}
      initialLabelSizeId={initialLabelSizeId}
      canEdit={permissions.has({ "settings.documentTemplates": "Edit" })}
    />
  );
}
