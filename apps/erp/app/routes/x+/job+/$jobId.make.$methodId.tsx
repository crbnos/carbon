// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import type { JSONContent } from "@carbon/react";
import { Spinner, useMount, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Suspense } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { CadModel, DeferredFiles } from "~/components";
import { usePanels } from "~/components/Layout";
import { usePermissions, useRouteData } from "~/hooks";
import {
  getJobCorrections,
  getPartDocuments
} from "~/modules/production/production.service";
import type { Job } from "~/modules/production/types";
import {
  JobBillOfMaterial,
  JobBillOfProcess,
  JobDocuments,
  JobEstimatesVsActuals
} from "~/modules/production/ui/Jobs";
import JobCorrections from "~/modules/production/ui/Jobs/JobCorrections";
import JobMakeMethodTools from "~/modules/production/ui/Jobs/JobMakeMethodTools";
import { requireCompanyRecord } from "~/modules/shared/shared.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Production.Jobs.View,
    { bypassRls: true }
  );

  const { jobId, methodId } = params;
  if (!jobId) throw new Error("Could not find jobId");
  if (!methodId) throw new Error("Could not find methodId");

  // `client` is the service role (bypassRls) and every read keys on the URL
  // ids: the make method must belong to this job and company.
  await requireCompanyRecord(client, "jobMakeMethod", companyId, {
    id: methodId,
    jobId
  });

  const [job, makeMethod, materials, operations, tags, corrections] =
    await Promise.all([
      api.production.getJob({ id: jobId }),
      api.production.getJobMakeMethodById({ jobMakeMethodId: methodId }),
      api.production.getJobMaterialsByMethodId({ jobMakeMethodId: methodId }),
      api.production.getJobOperationsByMethodId({ jobMakeMethodId: methodId }),
      api.shared.getTagsList({ table: "operation" }),
      getJobCorrections(client, methodId, companyId)
    ]);

  if (job.error) {
    throw redirect(
      path.to.jobs,
      await flash(request, error(job.error, "Failed to load job"))
    );
  }

  if (makeMethod.error) {
    throw redirect(
      path.to.job(jobId),
      await flash(
        request,
        error(makeMethod.error, "Failed to load job make method")
      )
    );
  }

  if (materials.error) {
    throw redirect(
      path.to.job(jobId),
      await flash(
        request,
        error(materials.error, "Failed to load job materials")
      )
    );
  }

  if (operations.error) {
    throw redirect(
      path.to.job(jobId),
      await flash(
        request,
        error(operations.error, "Failed to load job operations")
      )
    );
  }

  return {
    job: job.data,
    materials:
      materials?.data.map((m) => ({
        ...m,
        itemType: m.itemType as "Part",
        unitOfMeasureCode: m.unitOfMeasureCode ?? "",
        jobOperationId: m.jobOperationId ?? undefined
      })) ?? [],
    operations:
      operations.data?.map((o) => ({
        ...o,
        description: o.description ?? "",
        workCenterId: o.workCenterId ?? undefined,
        laborRate: o.laborRate ?? 0,
        machineRate: o.machineRate ?? 0,
        operationSupplierProcessId: o.operationSupplierProcessId ?? undefined,
        jobMakeMethodId: o.jobMakeMethodId ?? methodId,
        workInstruction: o.workInstruction as JSONContent | null
      })) ?? [],
    makeMethod: makeMethod.data,
    corrections: corrections.data ?? [],
    productionData: api.production
      .getProductionDataByOperations({
        jobOperationIds: operations?.data?.map((o) => o.id)
      })
      .then(dataOrThrow),
    files: getPartDocuments(client, companyId, makeMethod.data),
    model: api.shared
      .getModelByItemId({ itemId: makeMethod.data.itemId! })
      .then(dataOrThrow),
    tags: tags.data ?? []
  };
}

export default function JobMakeMethodRoute() {
  const permissions = usePermissions();
  const { methodId, jobId } = useParams();
  if (!methodId) throw new Error("Could not find methodId");
  if (!jobId) throw new Error("Could not find jobId");
  const routeData = useRouteData<{ job: Job }>(path.to.job(jobId));
  const loaderData = useLoaderData<typeof loader>();
  const {
    job,
    makeMethod,
    materials,
    operations,
    productionData,
    tags,
    files,
    corrections
  } = loaderData;

  const { setIsExplorerCollapsed, isExplorerCollapsed } = usePanels();

  useMount(() => {
    if (isExplorerCollapsed) {
      setIsExplorerCollapsed(false);
    }
  });

  return (
    <div className="h-full w-full items-start overflow-y-auto scrollbar-hide">
      <VStack spacing={4} className="p-4">
        <JobMakeMethodTools makeMethod={makeMethod} />

        <JobBillOfProcess
          key={`bop:${methodId}`}
          jobMakeMethodId={methodId}
          materials={materials}
          // @ts-expect-error
          operations={operations}
          locationId={routeData?.job?.locationId ?? ""}
          tags={tags}
          itemId={makeMethod.itemId}
          salesOrderLineId={job.salesOrderLineId ?? ""}
          customerId={job.customerId ?? ""}
        />
        <JobBillOfMaterial
          key={`bom:${methodId}`}
          jobMakeMethodId={methodId}
          // @ts-expect-error TS2322 - TODO: fix type
          materials={materials}
          // @ts-expect-error
          operations={operations}
        />
        <JobCorrections
          key={`corrections:${methodId}`}
          corrections={corrections}
        />
        <Suspense
          fallback={
            <div className="flex w-full h-full rounded bg-gradient-to-tr from-background to-card items-center justify-center min-h-[200px]">
              <Spinner className="h-10 w-10" />
            </div>
          }
        >
          <Await resolve={productionData}>
            {(resolvedProductionData) => (
              <JobEstimatesVsActuals
                materials={materials ?? []}
                // @ts-expect-error
                operations={operations}
                productionEvents={resolvedProductionData.events}
                productionQuantities={resolvedProductionData.quantities}
                notes={resolvedProductionData.notes}
              />
            )}
          </Await>
        </Suspense>
        <DeferredFiles resolve={files}>
          {(files) => (
            <JobDocuments
              files={files}
              jobId={jobId}
              bucket="parts"
              itemId={makeMethod.itemId}
              modelUpload={{ ...job }}
            />
          )}
        </DeferredFiles>
        <Suspense fallback={null}>
          <Await resolve={loaderData.model}>
            {(model) => (
              <CadModel
                key={`cad:${model.itemId}`}
                isReadOnly={!permissions.has(Permissions.Production.Jobs.Edit)}
                metadata={{
                  itemId: model?.itemId ?? undefined
                }}
                modelUpload={model ?? null}
                title="CAD Model"
                uploadClassName="aspect-square min-h-[420px] max-h-[70vh]"
                viewerClassName="aspect-square min-h-[420px] max-h-[70vh]"
              />
            )}
          </Await>
        </Suspense>
      </VStack>
    </div>
  );
}
