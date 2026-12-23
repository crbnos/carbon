// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { jobStatus } from "@carbon/database/lifecycle";
import { validationError, validator } from "@carbon/form";
import type { JSONContent } from "@carbon/react";
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  HStack,
  Spinner,
  useMount,
  VStack
} from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import { Suspense } from "react";
import { LuShoppingCart } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import {
  CadModel,
  DeferredFiles,
  Hyperlink,
  SupplierAvatar
} from "~/components";
import { usePanels } from "~/components/Layout";
import { usePermissions, useRouteData } from "~/hooks";
import { MethodSummary } from "~/modules/items/ui/MethodEditor/MethodSummary";
import {
  JOB_LOCKED_MESSAGE,
  jobFormRefusalField,
  jobValidator
} from "~/modules/production/production.models";
import {
  getJobCorrections,
  getJobReworkUnits
} from "~/modules/production/production.service";
import type { Job, JobPurchaseOrderLine } from "~/modules/production/types";
import {
  JobDocuments,
  JobEstimatesVsActuals,
  JobNotes,
  JobRiskRegister
} from "~/modules/production/ui/Jobs";
import JobCorrections from "~/modules/production/ui/Jobs/JobCorrections";
import JobMakeMethodTools from "~/modules/production/ui/Jobs/JobMakeMethodTools";
import {
  JobLiveProvider,
  JobOperationSummary
} from "~/modules/production/ui/Jobs/JobMethodPanels";
import JobReworkUnits from "~/modules/production/ui/Jobs/JobReworkUnits";
import PurchasingStatus from "~/modules/purchasing/ui/PurchaseOrder/PurchasingStatus";
import { requireCompanyRecord } from "~/modules/shared/shared.service";
import { useItems } from "~/stores";
import type { StorageItem } from "~/types";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Production.Jobs.View,
    { bypassRls: true }
  );

  const { jobId } = params;
  if (!jobId) throw new Error("Could not find jobId");

  // `client` is the service role (bypassRls) and every read keys on the URL id,
  // so the job must be this company's. The check runs beside the reads it
  // guards, not before them: it rejects the whole batch, and nothing read here
  // is returned unless it passes.
  const [, job, rootMethod] = await Promise.all([
    requireCompanyRecord(client, "job", companyId, { id: jobId }),
    api.production.getJob({ id: jobId }),
    api.production.getRootMakeMethod({ jobId })
  ]);
  if (job.error) {
    throw redirect(
      path.to.jobs,
      await flash(request, error(job.error, "Failed to load job"))
    );
  }

  const reworkUnits = job.data.reworkFromStock
    ? await getJobReworkUnits(client, jobId, companyId)
    : null;
  if (reworkUnits?.error) {
    throw redirect(
      path.to.jobs,
      await flash(request, error(reworkUnits.error, "Failed to load units"))
    );
  }

  if (rootMethod.error) {
    return {
      reworkUnits: reworkUnits?.data ?? null,
      notes: (job.data?.notes ?? {}) as JSONContent,
      purchaseOrderLines: api.production.getJobPurchaseOrderLines({ jobId }),
      materials: [],
      operations: [],
      makeMethod: null,
      corrections: [],
      files: Promise.resolve([] as StorageItem[]),
      productionData: Promise.resolve({
        quantities: [],
        events: [],
        notes: [],
        asOf: datetime.timestamp()
      }),
      methodSummary: null
    };
  }

  const methodId = rootMethod.data.id;

  const root = { type: "job" as const, id: methodId };
  const [materials, operations, makeMethod, corrections, methodSummary] =
    await Promise.all([
      api.production.getJobMaterialsByMethodId({ jobMakeMethodId: methodId }),
      api.production.getJobOperationsByMethodId({ jobMakeMethodId: methodId }),
      api.production.getJobMakeMethodById({ jobMakeMethodId: methodId }),
      getJobCorrections(client, methodId, companyId),
      api.items.getMethodSummary({ root })
    ]);
  if (methodSummary.error) {
    throw redirect(
      path.to.jobs,
      await flash(request, error(methodSummary.error, "Failed to load method"))
    );
  }

  return {
    reworkUnits: reworkUnits?.data ?? null,
    notes: (job.data?.notes ?? {}) as JSONContent,
    purchaseOrderLines: api.production.getJobPurchaseOrderLines({ jobId }),
    materials:
      materials?.data?.map((m) => ({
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
        workInstruction: o.workInstruction as JSONContent
      })) ?? [],
    makeMethod: makeMethod.data ?? null,
    corrections: corrections.data ?? [],
    files: api.production
      .getJobDocumentsWithItemId({
        job: job.data,
        itemId: rootMethod.data.itemId
      })
      .then(dataOrThrow),
    productionData: api.production
      .getProductionDataByOperations({
        jobOperationIds: operations?.data?.map((o) => o.id) ?? []
      })
      .then(dataOrThrow)
      // The instant open events are measured to: the server and the browser
      // render the same actual times.
      .then((data) => ({ ...data, asOf: datetime.timestamp() })),
    methodSummary: methodSummary.data
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(jobValidator).request(args, {
    params: ["jobId"]
  });
  if ("invalid" in input) return input.invalid;
  const { jobId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.production.updateJobDetails({
    ...input.data,
    id: jobId,
    customFields: setCustomFields(input.formData ?? new FormData())
  });
  // The item cannot complete to the job's asset: say so on the item field.
  if (
    result.error?.category === "rule" &&
    result.error.message !== JOB_LOCKED_MESSAGE
  ) {
    return validationError({ fieldErrors: { itemId: result.error.message } });
  }
  // The charge number is refused, or the project's budget blocks the save.
  const field = jobFormRefusalField(result.error?.category);
  if (result.error && field) {
    return validationError({ fieldErrors: { [field]: result.error.message } });
  }
  // A budget warning saves the job; the flash says by how much it runs over.
  return respond(args.request, result).redirect(path.to.job(jobId), {
    message: result.data?.budgetNote
      ? `Updated job. ${result.data.budgetNote}`
      : "Updated job"
  });
}

type JobDetailsData = ReturnType<typeof useLoaderData<typeof loader>>;

export default function JobDetailsRoute() {
  const {
    notes,
    purchaseOrderLines,
    materials,
    operations,
    makeMethod,
    productionData,
    files,
    corrections,
    methodSummary,
    reworkUnits
  } = useLoaderData<typeof loader>();
  const { jobId } = useParams();
  if (!jobId) throw new Error("Could not find jobId");
  const permissions = usePermissions();
  const canEdit = permissions.has(Permissions.Production.Jobs.Edit);

  const { setIsExplorerCollapsed, isExplorerCollapsed } = usePanels();

  useMount(() => {
    if (isExplorerCollapsed) {
      setIsExplorerCollapsed(false);
    }
  });

  const jobData = useRouteData<{ job: Job }>(path.to.job(jobId));

  if (!jobData) throw new Error("Could not find job data");
  const job = jobData.job;

  return (
    <div className="h-full w-full items-start overflow-y-auto scrollbar-hide">
      <VStack spacing={4} className="p-4">
        <JobMakeMethodTools makeMethod={makeMethod ?? undefined} />

        <JobNotes
          id={jobId}
          title={job.jobId ?? ""}
          subTitle={job.itemReadableIdWithRevision ?? ""}
          notes={notes}
        />

        {reworkUnits && (
          <JobReworkUnitsSection
            jobId={jobId}
            job={job}
            units={reworkUnits}
            canEdit={canEdit}
          />
        )}

        {makeMethod?.id && (
          <JobMethodSection
            methodId={makeMethod.id}
            job={job}
            operations={operations}
            methodSummary={methodSummary}
            corrections={corrections}
            canEdit={canEdit}
          />
        )}
        <Suspense>
          <Await resolve={purchaseOrderLines}>
            {(purchaseOrderLines) => (
              <JobPurchaseOrderLines
                purchaseOrderLines={purchaseOrderLines.data ?? []}
              />
            )}
          </Await>
        </Suspense>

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
                asOf={resolvedProductionData.asOf}
              />
            )}
          </Await>
        </Suspense>

        <DeferredFiles resolve={files}>
          {(resolvedFiles) => (
            <JobDocuments
              files={resolvedFiles}
              jobId={job.id ?? ""}
              bucket="parts"
              itemId={makeMethod?.itemId ?? job.itemId}
              modelUpload={{ ...job }}
            />
          )}
        </DeferredFiles>

        <JobCadModel job={job} isReadOnly={!canEdit} />
        <JobRiskRegister jobId={jobId} itemId={job.itemId ?? ""} />
      </VStack>
    </div>
  );
}

function JobReworkUnitsSection({
  jobId,
  job,
  units,
  canEdit
}: {
  jobId: string;
  job: Job;
  units: NonNullable<JobDetailsData["reworkUnits"]>;
  canEdit: boolean;
}) {
  return (
    <JobReworkUnits
      jobId={jobId}
      itemId={job.itemId ?? ""}
      locationId={job.locationId ?? ""}
      trackingType={job.itemTrackingType ?? null}
      status={job.status ?? ""}
      units={units}
      canEdit={canEdit}
    />
  );
}

function JobMethodSection({
  methodId,
  job,
  operations,
  methodSummary,
  corrections,
  canEdit
}: {
  methodId: string;
  job: Job;
  operations: JobDetailsData["operations"];
  methodSummary: JobDetailsData["methodSummary"];
  corrections: JobDetailsData["corrections"];
  canEdit: boolean;
}) {
  return (
    <>
      {methodSummary && (
        <JobLiveProvider operations={operations} job={job}>
          <MethodSummary
            root={{ type: "job", id: methodId }}
            summary={methodSummary}
            operationSummary={JobOperationSummary}
            isDisabled={
              !canEdit || jobStatus.is("locked", methodSummary.status as never)
            }
          />
        </JobLiveProvider>
      )}
      <JobCorrections
        key={`corrections:${methodId}`}
        corrections={corrections}
      />
    </>
  );
}

function JobCadModel({ job, isReadOnly }: { job: Job; isReadOnly: boolean }) {
  return (
    <CadModel
      isReadOnly={isReadOnly}
      metadata={{
        jobId: job.id ?? undefined,
        itemId: job.itemId ?? undefined
      }}
      modelUpload={job}
      title="CAD Model"
      uploadClassName="aspect-square min-h-[420px] max-h-[70vh]"
      viewerClassName="aspect-square min-h-[420px] max-h-[70vh]"
    />
  );
}

function JobPurchaseOrderLines({
  purchaseOrderLines
}: {
  purchaseOrderLines: JobPurchaseOrderLine[];
}) {
  if (purchaseOrderLines.length === 0) {
    return null;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Purchase Orders</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="border rounded-lg">
          {purchaseOrderLines.map((line, index) => (
            <div
              key={line.id}
              className={cn(
                "border-b p-6",
                index === purchaseOrderLines.length - 1 && "border-b-0"
              )}
            >
              <JobPurchaseOrderLineItem line={line} />
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function JobPurchaseOrderLineItem({ line }: { line: JobPurchaseOrderLine }) {
  const [items] = useItems();
  const item = items.find((i) => i.id === line.itemId);

  const isPartiallyShipped = (line.quantityShipped ?? 0) > 0;
  const isShipped = (line.quantityShipped ?? 0) >= (line.purchaseQuantity ?? 0);

  const isPartiallyReceived = (line.quantityReceived ?? 0) > 0;
  const isReceived =
    (line.quantityReceived ?? 0) >= (line.purchaseQuantity ?? 0);

  const status = isReceived
    ? "Received"
    : isPartiallyReceived
      ? "Partially Received"
      : isShipped
        ? "Shipped"
        : isPartiallyShipped
          ? "Partially Shipped"
          : "To Ship";

  const statusColor = isReceived
    ? "green"
    : isPartiallyReceived
      ? "yellow"
      : isShipped
        ? "blue"
        : isPartiallyShipped
          ? "orange"
          : "gray";

  return (
    <div className="flex flex-1 justify-between items-center w-full">
      <HStack spacing={4} className="w-2/3">
        <HStack spacing={4} className="flex-1">
          <div className="bg-muted border rounded-full flex items-center justify-center p-2">
            <LuShoppingCart className="size-4" />
          </div>
          <VStack spacing={0}>
            <Hyperlink
              className="text-sm font-medium"
              to={path.to.purchaseOrder(line.purchaseOrder.id)}
            >
              {line.purchaseOrder.purchaseOrderId}
            </Hyperlink>
            <PurchasingStatus status={line.purchaseOrder.status} />
          </VStack>
          <VStack className="items-center" spacing={0}>
            <span className="text-sm font-medium text-center">
              {item?.readableIdWithRevision}
            </span>
            <span className="text-xs text-muted-foreground text-center">
              {item?.name}
            </span>
          </VStack>
        </HStack>
      </HStack>
      <div className="flex flex-col items-end justify-center gap-1">
        <SupplierAvatar
          className="text-sm"
          supplierId={line.purchaseOrder.supplierId}
        />
        <Badge variant={statusColor}>{status}</Badge>
      </div>
    </div>
  );
}
