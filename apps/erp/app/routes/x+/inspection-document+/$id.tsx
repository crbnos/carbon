// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import type { JSONContent } from "@carbon/react";
import { ClientOnly, Spinner, useDisclosure } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { lazy, Suspense, useState } from "react";
import type {
  LoaderFunctionArgs,
  MetaFunction,
  ShouldRevalidateFunction
} from "react-router";
import { useLoaderData } from "react-router";
import {
  getBalloons,
  getInspectionDocument,
  getInspectionDocumentParameters,
  getInspectionFeatures
} from "~/modules/quality/quality.service";
import type { InspectionDocumentContent } from "~/modules/quality/types";
import InspectionDocumentCopyFromModal from "~/modules/quality/ui/InspectionDocument/InspectionDocumentCopyFromModal";
import type { SamplingRule } from "~/modules/quality/ui/InspectionDocument/SamplingRuleModal";
import type { BreadcrumbSegment, Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

const InspectionDocumentEditor = lazy(
  () =>
    import("~/modules/quality/ui/InspectionDocument/InspectionDocumentEditor")
);

export const handle: Handle = {
  breadcrumb: (_params: unknown, data: any): BreadcrumbSegment[] => {
    const segments: BreadcrumbSegment[] = [
      { breadcrumb: msg`Quality`, to: path.to.quality },
      { breadcrumb: msg`Inspection Plans`, to: path.to.inspectionDocuments }
    ];
    const name = data?.diagram?.name;
    return name ? [...segments, { breadcrumb: name }] : segments;
  }
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.diagram?.name, "Inspection Plan");

/**
 * The editor saves itself, and each save's response already carries the
 * saved rows — reloading the plan after every edit would only slow the next
 * save down.
 */
export const shouldRevalidate: ShouldRevalidateFunction = ({
  formAction,
  defaultShouldRevalidate
}) => (formAction?.endsWith("/save") ? false : defaultShouldRevalidate);

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { companyId, api } = await authorize(
    request,
    Permissions.Quality.InspectionPlans.View
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const serviceRole = await getCarbonServiceRole();
  const [
    diagram,
    featuresResult,
    balloonsResult,
    unitOfMeasuresResult,
    gaugeTypesResult,
    companySettings,
    parametersResult
  ] = await Promise.all([
    getInspectionDocument(serviceRole, id, companyId),
    getInspectionFeatures(serviceRole, id),
    getBalloons(serviceRole, id),
    api.items.getUnitOfMeasuresList({}),
    api.quality.getGaugeTypesList({}),
    api.settings.getCompanySettings({}),
    getInspectionDocumentParameters(serviceRole, id, companyId)
  ]);

  if (diagram.error) {
    throw redirect(
      path.to.inspectionDocuments,
      await flash(
        request,
        error(diagram.error, "Failed to load inspection plan")
      )
    );
  }

  if (!diagram.data) {
    throw redirect(path.to.inspectionDocuments);
  }

  if (diagram.data.companyId !== companyId) {
    throw redirect(path.to.inspectionDocuments);
  }

  const versions = await api.quality.getInspectionDocumentVersions({ id });

  const features = featuresResult.data ?? [];
  const balloons = balloonsResult.data ?? [];

  const unitOfMeasures = unitOfMeasuresResult?.data ?? [];

  return {
    diagram: diagram.data,
    features,
    balloons,
    unitOfMeasures,
    gaugeTypes: gaugeTypesResult.data ?? [],
    parameters: parametersResult.data ?? [],
    versions: versions.data ?? [],
    samplingStandard:
      ((companySettings.data as any)?.samplingStandard as
        | "ANSI_Z1_4"
        | "ISO_2859_1") ?? "ANSI_Z1_4"
  };
}

export default function BalloonDetailRoute() {
  const {
    diagram,
    features,
    balloons,
    unitOfMeasures,
    gaugeTypes,
    parameters,
    versions,
    samplingStandard
  } = useLoaderData<typeof loader>();
  const content = diagram.content as InspectionDocumentContent | null;
  const copyFrom = useDisclosure();
  // The editor edits its own copy of the plan and saves the changes. Copy
  // From replaces the plan under it, so the editor starts again from what
  // the loader returns after the copy.
  const [copies, setCopies] = useState(0);

  return (
    <div className="flex flex-col h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] overflow-hidden w-full">
      <ClientOnly
        fallback={
          <div className="flex h-full w-full items-center justify-center">
            <Spinner className="h-8 w-8" />
          </div>
        }
      >
        {() => (
          <Suspense
            fallback={
              <div className="flex h-full w-full items-center justify-center">
                <Spinner className="h-8 w-8" />
              </div>
            }
          >
            <InspectionDocumentEditor
              key={`${diagram.id}:${copies}`}
              diagramId={diagram.id}
              name={diagram.name}
              partId={diagram.partId}
              content={content}
              features={features}
              balloons={balloons}
              unitOfMeasures={unitOfMeasures}
              gaugeTypes={gaugeTypes}
              parameters={parameters}
              workInstruction={
                (diagram.workInstruction as JSONContent | null) ?? null
              }
              sampling={(diagram.sampling as SamplingRule | null) ?? null}
              samplingStandard={samplingStandard}
              model={diagram.model}
              version={diagram.version}
              status={diagram.status}
              versions={versions}
              onCopyFrom={copyFrom.onOpen}
            />
          </Suspense>
        )}
      </ClientOnly>
      <InspectionDocumentCopyFromModal
        partId={diagram.partId}
        id={diagram.id}
        open={copyFrom.isOpen}
        onClose={copyFrom.onClose}
        onCopied={() => setCopies((count) => count + 1)}
      />
    </div>
  );
}
