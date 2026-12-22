// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { purchaseOrderStatus } from "@carbon/database/lifecycle";
import { Hidden, NumberControlled, ValidatedForm } from "@carbon/form";
import { cachedApiQuery, useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  HStack,
  MENU_ITEM_SHORTCUTS,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  SplitButton,
  Status,
  toast,
  useDisclosure,
  useMount,
  useViewport,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { formatDate } from "@carbon/utils/date";
import { INPUT_FORMAT } from "@carbon/utils/format";
import {
  getLocalTimeZone,
  isSameDay,
  parseDate,
  today
} from "@internationalized/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { flushSync } from "react-dom";
import {
  LuBlocks,
  LuCheckCheck,
  LuChevronDown,
  LuCircleCheck,
  LuCirclePause,
  LuCirclePlay,
  LuCircleStop,
  LuClipboardList,
  LuGauge,
  LuClock,
  LuFileCheck,
  LuFolderKanban,
  LuList,
  LuListChecks,
  LuLoaderCircle,
  LuPackageCheck,
  LuQrCode,
  LuSettings,
  LuShoppingCart,
  LuSquareSigma,
  LuTable,
  LuTrash,
  LuTriangleAlert,
  LuTvMinimalPlay,
  LuWorkflow,
  LuZap
} from "react-icons/lu";
import { RiProgress8Line } from "react-icons/ri";
import type { FetcherWithComponents } from "react-router";
import { Link, useFetcher, useNavigate, useParams } from "react-router";
import { DateTime, EmployeeAvatar } from "~/components";
import { useAuditLog } from "~/components/AuditLog";
import {
  EditDocumentMenuItem,
  useDocumentEditModal
} from "~/components/DocumentEditModal";
import { Location, StorageUnit } from "~/components/Form";
import { usePanels } from "~/components/Layout";
import { RecordAction, RecordHeader } from "~/components/Layout/RecordHeader";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import Select from "~/components/Select";
import SupplierAvatar from "~/components/SupplierAvatar";
import { flattenTree } from "~/components/TreeView";
import {
  useBaseCurrency,
  useOptimisticLocation,
  usePermissions,
  useQuantityFormatter,
  useRouteData,
  useUser
} from "~/hooks";
import { useCompanySettings } from "~/hooks/useCompanySettings";
import { usePullFromLocationIds } from "~/hooks/usePullFromLocationIds";
import {
  deadlineRequiresDueDate,
  isJobDeletable,
  jobCompleteValidator,
  jobReceiveValidator
} from "~/modules/production/production.models";
import type { JobProjectCharge } from "~/modules/production/production.service";
import { getJobMethodTree } from "~/modules/production/production.utils";
import type { Job } from "~/modules/production/types";
import type { action as cancelAction } from "~/routes/x+/job+/$jobId.cancel";
import type { action as completeAction } from "~/routes/x+/job+/$jobId.complete";
import type { action as receiveAction } from "~/routes/x+/job+/$jobId.receive";
import type { action as statusAction } from "~/routes/x+/job+/$jobId.status";
import { useSuppliers } from "~/stores";
import { generateBomIds } from "~/utils/bom";
import { path } from "~/utils/path";
import {
  type EarlyReceiptRefusal,
  type EarlyReceiptSummary,
  getEarlyReceiptConfirmation,
  getEarlyReceiptRefusal,
  getEarlyReceiptSummary,
  getReceiptConfirmation,
  getTrackedReceiptQuantity,
  isSerialReceiptBlockedByHolds,
  type JobReceiptSnapshot,
  receiptHasTrackedOutput,
  type SerialCompleteChoice
} from "./job-complete-logic";
import {
  makeMethodsMissingOperations,
  materialsWithoutStorageUnit
} from "./job-release-logic";
import JobStatus from "./JobStatus";
import { type JobRelease, useJobRelease } from "./useJobRelease";

const JobHeader = () => {
  const navigate = useNavigate();
  const { t } = useLingui();
  const getExplorerLabel = (type: string) => {
    switch (type) {
      case "materials":
        return t`Materials`;
      case "operations":
        return t`Operations`;
      case "dag":
        return "Workflow";
      case "step-records":
        return t`Step Records`;
      case "inspection-results":
        return t`Inspection Results`;
      case "events":
        return t`Production Events`;
      case "quantities":
        return t`Production Quantities`;
      case "record":
        return t`Production Record`;
      default:
        return t`Job`;
    }
  };
  const permissions = usePermissions();
  const { isPhone } = useViewport();
  const { jobId } = useParams();
  if (!jobId) throw new Error("jobId not found");
  const documentEdit = useDocumentEditModal("jobTraveler", jobId);

  const { company } = useUser();
  const location = useOptimisticLocation();
  const { toggleExplorer, toggleProperties } = usePanels();
  const { trigger: auditLogTrigger, drawer: auditLogDrawer } = useAuditLog({
    entityType: "productionJob",
    entityId: jobId,
    companyId: company.id,
    variant: "dropdown"
  });

  const releaseModal = useDisclosure();
  const cancelModal = useDisclosure();
  const completeModal = useDisclosure();
  const receiveModal = useDisclosure();
  const deleteJobModal = useDisclosure();
  const expediteModal = useDisclosure();
  const routeData = useRouteData<{
    job: Job;
    receiptHolds: JobReceiptSnapshot["holds"];
    projectCharge?: JobProjectCharge | null;
    pickingLists?: { id: string; pickingListId: string }[];
    unbatchedBatchableOperations?: number;
  }>(path.to.job(jobId));
  const projectCharge = routeData?.projectCharge;

  const statusFetcher = useAction<typeof statusAction>({
    onSuccess: () => toast.success(t`Updated job status`)
  });
  const complete = useAction<typeof completeAction>({
    onSuccess: ({ data }) => {
      if (!data) return;
      toast.success(t`Job completed successfully`);
      if (data.warning) toast.error(data.warning);
    }
  });
  const receive = useAction<typeof receiveAction>({
    onSuccess: () => toast.success(t`Finished units received`)
  });
  const release = useJobRelease();
  const cancel = useAction<typeof cancelAction>({
    onSuccess: ({ data }) => {
      toast.success(t`Job cancelled`);
      if (data?.warning) toast.error(data.warning);
    }
  });
  // A pause stops the job's running timers: the first press returns them, so
  // the person pausing sees whose work stops before confirming.
  const pauseModal = useDisclosure();
  const pause = useAction<typeof statusAction>({
    onSuccess: (result) => {
      if ("runningTimers" in result) {
        pauseModal.onOpen();
        return;
      }
      pauseModal.onClose();
      toast.success(t`Job paused`);
      if (result.data && "warning" in result.data && result.data.warning) {
        toast.error(result.data.warning);
      }
    }
  });
  const runningTimers =
    pause.data && "runningTimers" in pause.data ? pause.data.runningTimers : [];
  const expediteFetcher = useFetcher<{
    expedite: {
      projectedCompletionAt: string | null;
      cause: string | null;
    } | null;
  }>();
  const status = routeData?.job?.status;
  // A hint: receive_finished_job_output refuses the same jobs. Their output is
  // received when the job completes.
  const canReceiveFinishedUnits =
    ["Ready", "In Progress", "Paused"].includes(status ?? "") &&
    !routeData?.job?.fixedAssetId &&
    !routeData?.job?.fixedAssetClassId &&
    !projectCharge?.consumeToProject &&
    routeData?.job?.itemTrackingType !== "Non-Inventory" &&
    routeData?.job?.itemTrackingType !== "Batch";
  const unbatchedBatchableOperations =
    routeData?.unbatchedBatchableOperations ?? 0;

  const getOptionFromPath = (jobId: string) => {
    if (location.pathname.includes(path.to.jobMaterials(jobId)))
      return "materials";
    if (location.pathname.includes(path.to.jobOperations(jobId)))
      return "operations";
    if (location.pathname.includes(path.to.jobOperationStepRecords(jobId)))
      return "step-records";
    if (location.pathname.includes(path.to.jobInspectionResults(jobId)))
      return "inspection-results";
    if (location.pathname.includes(path.to.jobProductionEvents(jobId)))
      return "events";
    if (location.pathname.includes(path.to.jobProductionQuantities(jobId)))
      return "quantities";
    if (location.pathname.includes(path.to.jobProductionRecord(jobId)))
      return "record";
    if (location.pathname.includes(path.to.jobDag(jobId))) return "dag";
    return "details";
  };

  const currentValue = getOptionFromPath(jobId);

  const markAsPlanned = () => {
    if (status === "Planned") return;
    statusFetcher.submit(
      {
        status: "Planned"
      },
      { method: "post", action: path.to.jobStatus(jobId) }
    );
  };

  const todaysDate = useMemo(() => today(getLocalTimeZone()), []);

  // Forecast slack: calendar days between the projected completion (forward-ASAP
  // finish) and the promised due date. Positive = late, negative = early.
  const projectedCompletionAt = routeData?.job?.projectedCompletionAt;
  // Only a Hard or Soft Deadline promises a date; the form hides the rest.
  const jobDueDate = deadlineRequiresDueDate(routeData?.job?.deadlineType)
    ? routeData?.job?.dueDate
    : null;
  const slack = useMemo(() => {
    if (!projectedCompletionAt || !jobDueDate) return null;
    const days = parseDate(projectedCompletionAt.slice(0, 10)).compare(
      parseDate(jobDueDate)
    );
    if (days === 0) return null;
    return {
      late: days > 0,
      absDays: Math.abs(days),
      projectedDate: formatDate(projectedCompletionAt.slice(0, 10))
    };
  }, [projectedCompletionAt, jobDueDate]);

  const menuItems = (
    <>
      {auditLogTrigger}
      {["Ready", "In Progress", "Paused"].includes(status ?? "") && (
        <DropdownMenuItem asChild>
          <a
            href={path.to.external.mesJob(jobId)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <DropdownMenuIcon icon={<LuTvMinimalPlay />} />
            <Trans>Open in MES</Trans>
          </a>
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={
          !["Ready", "In Progress", "Paused"].includes(status ?? "") ||
          expediteFetcher.state !== "idle" ||
          !permissions.has(Permissions.Production.Jobs.View)
        }
        onClick={() => {
          expediteModal.onOpen();
          expediteFetcher.submit(
            {},
            { method: "post", action: path.to.jobExpedite(jobId) }
          );
        }}
      >
        <DropdownMenuIcon icon={<LuZap />} />
        {t`Best case…`}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={
          !["Cancelled", "Completed"].includes(routeData?.job?.status ?? "") ||
          statusFetcher.state !== "idle" ||
          pause.state !== "idle" ||
          !permissions.has(Permissions.Production.Jobs.Edit)
        }
        onClick={() => {
          statusFetcher.submit(
            {
              status:
                routeData?.job?.status === "Cancelled" ? "Draft" : "In Progress"
            },
            {
              method: "post",
              action: path.to.jobStatus(jobId)
            }
          );
        }}
      >
        <DropdownMenuIcon icon={<LuLoaderCircle />} />
        <Trans>Reopen</Trans>
      </DropdownMenuItem>
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.delete}
        disabled={
          !permissions.has(Permissions.Production.Jobs.Full) ||
          !permissions.is("employee") ||
          !isJobDeletable(routeData?.job?.status)
        }
        destructive
        onClick={deleteJobModal.onOpen}
      >
        <DropdownMenuIcon icon={<LuTrash />} />
        <Trans>Delete Job</Trans>
      </DropdownMenuItem>
    </>
  );
  const isReleasable = ["Draft", "Planned"].includes(status ?? "");
  const statusBadges = (
    <>
      <JobStatus status={routeData?.job?.status} />
      {["Draft", "Planned", "In Progress", "Ready", "Paused"].includes(
        routeData?.job?.status ?? ""
      ) && (
        <>
          {jobDueDate && isSameDay(parseDate(jobDueDate), todaysDate) && (
            <JobStatus status="Due Today" />
          )}
          {jobDueDate && parseDate(jobDueDate).compare(todaysDate) < 0 && (
            <JobStatus status="Overdue" />
          )}
          {slack && (
            <Status
              color={slack.late ? "red" : "green"}
              tooltip={`${t`Projected completion`}: ${slack.projectedDate}`}
            >
              {slack.late
                ? t`${slack.absDays}d late`
                : t`${slack.absDays}d early`}
            </Status>
          )}
        </>
      )}
      {projectCharge?.consumeToProject && (
        <Badge variant="secondary">
          <Trans>Consumes to project</Trans>
        </Badge>
      )}
      {projectCharge?.receiveToProjectStock && (
        <Badge variant="secondary">
          <Trans>Receives to project stock</Trans>
        </Badge>
      )}
      {unbatchedBatchableOperations > 0 && (
        <Status
          color="gray"
          tooltip={
            unbatchedBatchableOperations === 1
              ? t`1 batchable operation is not in a batch — it runs individually until batched`
              : t`${unbatchedBatchableOperations} batchable operations are not in a batch — they run individually until batched`
          }
        >
          {t`${unbatchedBatchableOperations} awaiting batching`}
        </Status>
      )}
    </>
  );

  // Phones: the hero line under the app bar, "item · Qty N".
  const jobQuantity = routeData?.job?.quantity;
  const heroSubtitle =
    [
      routeData?.job?.itemReadableIdWithRevision,
      jobQuantity != null ? t`Qty ${jobQuantity}` : null
    ]
      .filter(Boolean)
      .join(" · ") || undefined;

  return (
    <>
      <RecordHeader
        title={routeData?.job?.jobId}
        titleTo={path.to.jobDetails(jobId)}
        copyValue={routeData?.job?.jobId ?? ""}
        menu={menuItems}
        status={statusBadges}
        subtitle={heroSubtitle}
        onToggleExplorer={toggleExplorer}
        onToggleProperties={toggleProperties}
        actions={
          <>
            {projectCharge?.project && (
              <RecordAction slot="overflow">
                <Button
                  leftIcon={<LuFolderKanban />}
                  variant="secondary"
                  asChild
                >
                  <Link
                    to={
                      projectCharge.element
                        ? path.to.projectElement(
                            projectCharge.project.id,
                            projectCharge.element.id
                          )
                        : path.to.projectElements(projectCharge.project.id)
                    }
                  >
                    {projectCharge.element?.readableId ??
                      projectCharge.project.identifier ??
                      projectCharge.project.name}
                  </Link>
                </Button>
              </RecordAction>
            )}
            {routeData?.job?.salesOrderId &&
              routeData?.job.salesOrderLineId && (
                <RecordAction slot="overflow">
                  <Button
                    leftIcon={<RiProgress8Line />}
                    variant="secondary"
                    asChild
                  >
                    <Link
                      to={path.to.salesOrderLine(
                        routeData?.job?.salesOrderId,
                        routeData?.job?.salesOrderLineId
                      )}
                    >
                      <Trans>Sales Order</Trans>
                    </Link>
                  </Button>
                </RecordAction>
              )}
            <RecordAction slot="overflow">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    leftIcon={
                      currentValue === "details" ? <LuList /> : <LuTable />
                    }
                    rightIcon={<LuChevronDown />}
                    variant="secondary"
                  >
                    {getExplorerLabel(currentValue)}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-56">
                  <DropdownMenuItem asChild>
                    <a
                      target="_blank"
                      href={path.to.file.jobTravelerByJobId(jobId)}
                      rel="noreferrer"
                    >
                      <DropdownMenuIcon icon={<LuQrCode />} />
                      <Trans>Job Traveler</Trans>
                    </a>
                  </DropdownMenuItem>
                  {permissions.has(Permissions.Inventory.PickingLists.View) &&
                    routeData?.pickingLists?.map((list) => (
                      <DropdownMenuItem asChild key={list.id}>
                        <Link to={path.to.pickingList(list.id)}>
                          <DropdownMenuIcon icon={<LuListChecks />} />
                          <Trans>Pick List</Trans> {list.pickingListId}
                        </Link>
                      </DropdownMenuItem>
                    ))}
                  {documentEdit.canEdit && (
                    <EditDocumentMenuItem onSelect={documentEdit.openEditor} />
                  )}
                  <DropdownMenuRadioGroup
                    value={currentValue}
                    onValueChange={(option) => {
                      navigate(getExplorePath(jobId, option));
                    }}
                  >
                    <DropdownMenuRadioItem value="details">
                      <DropdownMenuIcon icon={getExplorerMenuIcon("details")} />
                      {getExplorerLabel("details")}
                    </DropdownMenuRadioItem>
                    <DropdownMenuSeparator />
                    {[
                      "materials",
                      "operations",
                      ...(status !== "Draft" && status !== "Planned"
                        ? ["dag"]
                        : [])
                    ].map((i) => (
                      <DropdownMenuRadioItem value={i} key={i}>
                        <DropdownMenuIcon icon={getExplorerMenuIcon(i)} />
                        {getExplorerLabel(i)}
                      </DropdownMenuRadioItem>
                    ))}
                    <DropdownMenuSeparator />
                    {[
                      "events",
                      "quantities",
                      "step-records",
                      "inspection-results",
                      "record"
                    ].map((i) => (
                      <DropdownMenuRadioItem value={i} key={i}>
                        <DropdownMenuIcon icon={getExplorerMenuIcon(i)} />
                        {getExplorerLabel(i)}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </RecordAction>

            {status !== "Paused" ? (
              // Phones: Pause shows only while it can act (Ready or In Progress).
              isPhone &&
              !["Ready", "In Progress"].includes(status ?? "") ? null : (
                <RecordAction slot="secondary">
                  {/* `pause.submit`, not a form: its answer always reaches
                      onSuccess, which opens the confirmation. */}
                  <Button
                    isLoading={pause.state !== "idle"}
                    isDisabled={
                      !["Ready", "In Progress"].includes(status ?? "") ||
                      pause.state !== "idle" ||
                      statusFetcher.state !== "idle" ||
                      !permissions.has(Permissions.Production.Jobs.Edit)
                    }
                    leftIcon={<LuCirclePause />}
                    onClick={() =>
                      pause.submit(
                        { status: "Paused" },
                        { method: "post", action: path.to.jobStatus(jobId) }
                      )
                    }
                    variant="secondary"
                  >
                    <Trans>Pause</Trans>
                  </Button>
                </RecordAction>
              )
            ) : (
              <RecordAction slot="secondary">
                <statusFetcher.Form
                  method="post"
                  action={path.to.jobStatus(jobId)}
                >
                  <input type="hidden" name="status" value="Ready" />
                  <Button
                    isLoading={
                      statusFetcher.state !== "idle" &&
                      statusFetcher.formData?.get("status") === "Ready"
                    }
                    isDisabled={
                      statusFetcher.state !== "idle" ||
                      pause.state !== "idle" ||
                      !permissions.has(Permissions.Production.Jobs.Edit)
                    }
                    leftIcon={<LuCirclePlay />}
                    type="submit"
                  >
                    <Trans>Resume</Trans>
                  </Button>
                </statusFetcher.Form>
              </RecordAction>
            )}

            <RecordAction slot={isReleasable ? "primary" : "overflow"}>
              <SplitButton
                data-testid={getTestId("action", "job.release")}
                onClick={releaseModal.onOpen}
                isLoading={release.isPending}
                isDisabled={
                  !isReleasable ||
                  statusFetcher.state !== "idle" ||
                  pause.state !== "idle" ||
                  release.isPending ||
                  !permissions.has(Permissions.Production.Jobs.Edit) ||
                  (routeData?.job?.quantity === 0 &&
                    routeData?.job?.scrapQuantity === 0)
                }
                leftIcon={<LuCirclePlay />}
                variant={isReleasable ? "primary" : "secondary"}
                dropdownItems={[
                  {
                    label: <JobStatus status="Planned" />,
                    icon: <LuCheckCheck />,
                    onClick: markAsPlanned
                  }
                ]}
              >
                <Trans>Release</Trans>
              </SplitButton>
            </RecordAction>

            <RecordAction slot={isReleasable ? "overflow" : "primary"}>
              <Button
                data-testid={getTestId("action", "job.complete")}
                onClick={completeModal.onOpen}
                isLoading={complete.isPending}
                isDisabled={
                  ["Completed", "Cancelled"].includes(status ?? "") ||
                  statusFetcher.state !== "idle" ||
                  pause.state !== "idle" ||
                  !permissions.has(Permissions.Production.Jobs.Edit)
                }
                leftIcon={<LuCircleCheck />}
                variant={status === "Completed" ? "primary" : "secondary"}
              >
                <Trans>Complete</Trans>
              </Button>
            </RecordAction>
            {canReceiveFinishedUnits && (
              <RecordAction slot="overflow">
                <Button
                  data-testid={getTestId("action", "job.receive")}
                  onClick={receiveModal.onOpen}
                  isLoading={receive.isPending}
                  isDisabled={
                    statusFetcher.state !== "idle" ||
                    pause.state !== "idle" ||
                    receive.isPending ||
                    !permissions.has(Permissions.Production.Jobs.Edit)
                  }
                  leftIcon={<LuPackageCheck />}
                  variant="secondary"
                >
                  <Trans>Receive finished units</Trans>
                </Button>
              </RecordAction>
            )}
            <RecordAction slot="overflow">
              <Button
                data-testid={getTestId("action", "job.cancel")}
                onClick={cancelModal.onOpen}
                isLoading={cancel.isPending}
                isDisabled={
                  ["Cancelled", "Completed"].includes(status ?? "") ||
                  statusFetcher.state !== "idle" ||
                  pause.state !== "idle" ||
                  cancel.isPending ||
                  !permissions.has(Permissions.Production.Jobs.Edit)
                }
                leftIcon={<LuCircleStop />}
                variant="secondary"
              >
                <Trans>Cancel</Trans>
              </Button>
            </RecordAction>
          </>
        }
      />
      {!!routeData?.receiptHolds.length && (
        <Alert variant="warning" className="max-h-40 overflow-y-auto">
          <LuTriangleAlert />
          <AlertTitle>
            {t`Received ${routeData.job.quantityReceivedToInventory ?? 0} of ${routeData.job.quantity ?? 0}`}
          </AlertTitle>
          <AlertDescription>
            <ReceiptHoldList holds={routeData.receiptHolds} />
            {routeData.receiptHolds.some((unit) => !unit.rejected) && (
              <Trans>
                After Quality releases a unit, reopen the job to receive it.
              </Trans>
            )}
          </AlertDescription>
        </Alert>
      )}
      {releaseModal.openCount > 0 && (
        <JobStartModal
          key={`releaseModal-${releaseModal.openCount}`}
          open={releaseModal.isOpen}
          job={routeData?.job}
          onClose={releaseModal.onClose}
          release={release}
        />
      )}
      <JobCancelModal
        open={cancelModal.isOpen}
        job={routeData?.job}
        onClose={cancelModal.onClose}
        cancel={cancel}
      />
      <JobPauseModal
        open={pauseModal.isOpen && runningTimers.length > 0}
        job={routeData?.job}
        timers={runningTimers}
        onClose={pauseModal.onClose}
        pause={pause}
      />
      {completeModal.openCount > 0 && (
        <JobCompleteModal
          key={`completeModal-${completeModal.openCount}`}
          open={completeModal.isOpen}
          job={routeData?.job}
          onClose={completeModal.onClose}
          fetcher={complete}
        />
      )}
      {receiveModal.openCount > 0 && (
        <JobCompleteModal
          key={`receiveModal-${receiveModal.openCount}`}
          mode="receive"
          open={receiveModal.isOpen}
          job={routeData?.job}
          onClose={receiveModal.onClose}
          fetcher={receive}
        />
      )}
      <JobExpediteModal
        open={expediteModal.isOpen}
        job={routeData?.job}
        onClose={expediteModal.onClose}
        fetcher={expediteFetcher}
      />
      <ConfirmDelete
        action={path.to.deleteJob(jobId)}
        isOpen={deleteJobModal.isOpen}
        name={routeData?.job?.jobId!}
        text={`Are you sure you want to delete ${
          routeData?.job?.jobId!
        }? This cannot be undone.`}
        onCancel={() => {
          deleteJobModal.onClose();
        }}
        onSubmit={() => {
          deleteJobModal.onClose();
        }}
      />
      {auditLogDrawer}
      {documentEdit.modal}
    </>
  );
};

export default JobHeader;

function getExplorerMenuIcon(type: string) {
  switch (type) {
    case "materials":
      return <LuBlocks />;
    case "operations":
      return <LuSettings />;
    case "dag":
      return <LuWorkflow />;
    case "step-records":
      return <LuClipboardList />;
    case "inspection-results":
      return <LuGauge />;
    case "events":
      return <LuClock />;
    case "quantities":
      return <LuSquareSigma />;
    case "record":
      return <LuFileCheck />;
    default:
      return <LuCirclePlay />;
  }
}

const getExplorePath = (jobId: string, type: string) => {
  switch (type) {
    case "materials":
      return path.to.jobMaterials(jobId);
    case "operations":
      return path.to.jobOperations(jobId);
    case "dag":
      return path.to.jobDag(jobId);
    case "step-records":
      return path.to.jobOperationStepRecords(jobId);
    case "inspection-results":
      return path.to.jobInspectionResults(jobId);
    case "events":
      return path.to.jobProductionEvents(jobId);
    case "quantities":
      return path.to.jobProductionQuantities(jobId);
    case "record":
      return path.to.jobProductionRecord(jobId);
    default:
      return path.to.jobDetails(jobId);
  }
};

export function JobStartModal({
  open = true,
  job,
  onClose,
  release
}: {
  open?: boolean;
  job?: Job;
  release: JobRelease;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const baseCurrency = useBaseCurrency();
  const [suppliers] = useSuppliers();
  const companySettings = useCompanySettings();
  const strictBackflush = companySettings?.requireBackflushStorageUnit === true;
  const [loading, setLoading] = useState(true);
  // Assumed to apply while the locations load, so the dialog never offers a
  // release the route refuses.
  const pullFromLocationIds = usePullFromLocationIds();
  const strictAtJobLocation =
    strictBackflush &&
    (pullFromLocationIds === null ||
      (!!job?.locationId && pullFromLocationIds.includes(job.locationId)));
  const [storageUnitGaps, setStorageUnitGaps] = useState<
    { id: string; description: string }[]
  >([]);
  const [storageUnitCheckFailed, setStorageUnitCheckFailed] = useState(false);
  const missingStorageUnits = strictAtJobLocation ? storageUnitGaps : [];
  const [missingOperationAssemblies, setMissingOperationAssemblies] = useState<
    { bomId: string; description: string }[]
  >([]);
  const [
    eachOutsideOperationHasASupplier,
    setEachOutsideOperationHasASupplier
  ] = useState(false);
  const [hasOutsideOperations, setHasOutsideOperations] = useState(false);
  const [
    existingPurchaseOrdersBySupplierId,
    setExistingPurchaseOrdersBySupplierId
  ] = useState<Record<string, { id: string; purchaseOrderId: string }[]>>({});
  const [
    selectedPurchaseOrdersBySupplierId,
    setSelectedPurchaseOrdersBySupplierId
  ] = useState<Record<string, string>>({});
  // Outside operations whose process offers MORE THAN ONE supplier — the user
  // picks which one (defaulting to the first). Single-supplier and explicitly
  // assigned operations never appear here; they resolve automatically.
  const [outsideOperationChoices, setOutsideOperationChoices] = useState<
    {
      id: string;
      description: string;
      options: { supplierProcessId: string; supplierId: string }[];
    }[]
  >([]);
  const [
    selectedSupplierProcessByOperationId,
    setSelectedSupplierProcessByOperationId
  ] = useState<Record<string, string>>({});

  const validate = async (choicesOverride?: Record<string, string>) => {
    if (!carbon || !job) return;
    const [makeMethod, materials, operations, methodTree, storageUnitLines] =
      await Promise.all([
        carbon
          .from("jobMakeMethod")
          .select("*")
          .eq("jobId", job.id!)
          .is("parentMaterialId", null)
          .single(),
        carbon
          .from("jobMaterialWithMakeMethodId")
          .select("*")
          .eq("jobId", job.id!),
        carbon.from("jobOperation").select("*").eq("jobId", job.id!),
        getJobMethodTree(carbon, job.id!),
        strictBackflush
          ? carbon
              .from("jobMaterial")
              .select(
                "id, description, methodType, itemType, storageUnitId, item(itemTrackingType, readableIdWithRevision), storageUnit(name, effectiveNettable)"
              )
              .eq("jobId", job.id!)
              .eq("companyId", job.companyId!)
          : Promise.resolve({ data: [], error: null })
      ]);

    // Check for existing purchase order lines for outside operations
    const outsideOperations =
      operations.data?.filter(
        (op) => op.operationType === "Outside Processing"
      ) || [];
    // Started here, so it runs alongside the reads below. It never rejects.
    const supplierCurrenciesRead =
      outsideOperations.length > 0
        ? getJobSupplierCurrencies(job.id!)
        : Promise.resolve([]);
    const existingPurchaseOrderLines =
      outsideOperations.length > 0
        ? await carbon
            .from("purchaseOrderLine")
            .select("jobOperationId")
            .in(
              "jobOperationId",
              outsideOperations.map((op) => op.id)
            )
        : { data: [] };

    const existingJobOperationIds = new Set(
      existingPurchaseOrderLines.data?.map((pol) => pol.jobOperationId) ?? []
    );

    // Outside operations that still need handling (no existing purchase order line)
    const outsideOperationsWithoutPurchaseOrders = outsideOperations.filter(
      (op) => !existingJobOperationIds.has(op.id)
    );

    // Resolve each operation's supplier: its own supplier process, or — when the
    // operation has none — the sole supplier configured for its process. A process
    // with exactly one supplier is unambiguous, so it counts as assigned; a process
    // with zero or multiple suppliers still requires an explicit per-operation pick.
    type SupplierProcessRef = {
      id: string;
      supplierId: string;
      processId: string;
    };

    const outsideProcessIds = Array.from(
      new Set(
        outsideOperationsWithoutPurchaseOrders
          .map((op) => op.processId)
          .filter(Boolean) as string[]
      )
    );
    const explicitSupplierProcessIds = Array.from(
      new Set(
        outsideOperationsWithoutPurchaseOrders
          .map((op) => op.operationSupplierProcessId)
          .filter(Boolean) as string[]
      )
    );

    const supplierProcessesByProcess =
      outsideProcessIds.length > 0
        ? await carbon
            .from("supplierProcess")
            .select("id, supplierId, processId")
            .in("processId", outsideProcessIds)
        : { data: [] as SupplierProcessRef[] };
    const supplierProcessesById =
      explicitSupplierProcessIds.length > 0
        ? await carbon
            .from("supplierProcess")
            .select("id, supplierId, processId")
            .in("id", explicitSupplierProcessIds)
        : { data: [] as SupplierProcessRef[] };

    const supplierProcessById = new Map<string, SupplierProcessRef>();
    for (const sp of [
      ...(supplierProcessesByProcess.data ?? []),
      ...(supplierProcessesById.data ?? [])
    ]) {
      supplierProcessById.set(sp.id, sp);
    }
    const supplierProcessesByProcessId = new Map<
      string,
      SupplierProcessRef[]
    >();
    for (const sp of supplierProcessesByProcess.data ?? []) {
      const list = supplierProcessesByProcessId.get(sp.processId) ?? [];
      list.push(sp);
      supplierProcessesByProcessId.set(sp.processId, list);
    }

    // Resolve each operation's supplier: its own supplier process, the process's
    // sole supplier, or — when the process offers several — a user pick (defaulting
    // to the first candidate). Only a process with NO supplier at all is a genuine
    // "missing supplier". `choicesOverride` carries the picks on a re-run.
    const supplierProcessChoice =
      choicesOverride ?? selectedSupplierProcessByOperationId;
    const resolvedSupplierChoice: Record<string, string> = {};
    const operationChoices: {
      id: string;
      description: string;
      options: { supplierProcessId: string; supplierId: string }[];
    }[] = [];

    const resolveSupplierProcess = (op: {
      id: string;
      description: string | null;
      operationSupplierProcessId: string | null;
      processId: string | null;
    }): SupplierProcessRef | null => {
      if (op.operationSupplierProcessId) {
        return supplierProcessById.get(op.operationSupplierProcessId) ?? null;
      }
      const candidates = op.processId
        ? (supplierProcessesByProcessId.get(op.processId) ?? [])
        : [];
      if (candidates.length === 0) return null;
      if (candidates.length === 1) return candidates[0];
      // Multiple suppliers for the process — the user chooses which one.
      operationChoices.push({
        id: op.id,
        description: op.description ?? op.id,
        options: candidates.map((c) => ({
          supplierProcessId: c.id,
          supplierId: c.supplierId
        }))
      });
      const chosenId =
        supplierProcessChoice[op.id] &&
        candidates.some((c) => c.id === supplierProcessChoice[op.id])
          ? supplierProcessChoice[op.id]
          : candidates[0].id;
      resolvedSupplierChoice[op.id] = chosenId;
      return supplierProcessById.get(chosenId) ?? null;
    };

    const operationsWithSupplier = outsideOperationsWithoutPurchaseOrders.map(
      (op) => ({ op, supplierProcess: resolveSupplierProcess(op) })
    );

    const uniqueSupplierIds = new Set(
      operationsWithSupplier
        .map((entry) => entry.supplierProcess?.supplierId)
        .filter(Boolean) as string[]
    );

    setOutsideOperationChoices(operationChoices);
    setSelectedSupplierProcessByOperationId(resolvedSupplierChoice);

    if (uniqueSupplierIds.size) {
      // Only an order release can add to: a Draft or Planned Outside
      // Processing order of the supplier, in the supplier's currency.
      const [draftPurchaseOrders, supplierCurrencies] = await Promise.all([
        carbon
          .from("purchaseOrder")
          .select("id, purchaseOrderId, supplierId, currencyCode")
          .eq("companyId", job.companyId!)
          .eq("purchaseOrderType", "Outside Processing")
          .in("status", [...purchaseOrderStatus.sets.staging])
          .in("supplierId", Array.from(uniqueSupplierIds)),
        supplierCurrenciesRead
      ]);
      const currencyOf = new Map(
        (supplierCurrencies ?? []).map((supplier) => [
          supplier.id,
          supplier.currencyCode ?? baseCurrency
        ])
      );

      setExistingPurchaseOrdersBySupplierId(
        (draftPurchaseOrders.error ? [] : (draftPurchaseOrders.data ?? []))
          .filter(
            (po) =>
              supplierCurrencies !== null &&
              (po.currencyCode ?? baseCurrency) ===
                currencyOf.get(po.supplierId)
          )
          .reduce<Record<string, { id: string; purchaseOrderId: string }[]>>(
            (acc, po) => {
              acc[po.supplierId] = acc[po.supplierId] || [];
              acc[po.supplierId].push({
                id: po.id,
                purchaseOrderId: po.purchaseOrderId
              });
              return acc;
            },
            {}
          )
      );
    }

    setSelectedPurchaseOrdersBySupplierId((prev) =>
      Array.from(uniqueSupplierIds).reduce<Record<string, string>>(
        (acc, supplierId) => {
          acc[supplierId] = prev[supplierId] ?? "new";
          return acc;
        },
        {}
      )
    );

    const flatMethod =
      methodTree.data && methodTree.data.length > 0
        ? flattenTree(methodTree.data[0])
        : [];
    const bomIds = generateBomIds(flatMethod);
    const bomInfoByMakeMethodId = new Map(
      flatMethod.map((node, index) => [
        node.data.jobMaterialMakeMethodId,
        {
          bomId: bomIds[index],
          description: node.data.description || node.data.itemReadableId
        }
      ])
    );

    const missingAssemblies = makeMethodsMissingOperations(
      makeMethod.data?.id ?? null,
      materials.data ?? [],
      operations.data ?? []
    ).map((makeMethodId) => {
      const info = bomInfoByMakeMethodId.get(makeMethodId ?? "");
      return info
        ? { bomId: info.bomId, description: info.description }
        : { bomId: "?", description: makeMethodId ?? "Unknown" };
    });

    flushSync(() => {
      setMissingOperationAssemblies(missingAssemblies);
      setStorageUnitGaps(
        materialsWithoutStorageUnit(storageUnitLines.data ?? [])
      );
      setStorageUnitCheckFailed(!!storageUnitLines.error);

      // Show the release UI whenever there are outside operations still needing handling,
      // whether or not they have a supplier yet
      setHasOutsideOperations(
        outsideOperationsWithoutPurchaseOrders.length > 0
      );

      // An outside operation "has a supplier" when it resolves to one — either its
      // own supplier process or its process's sole supplier.
      setEachOutsideOperationHasASupplier(
        operationsWithSupplier.length === 0 ||
          operationsWithSupplier.every(
            (entry) => entry.supplierProcess !== null
          )
      );
    });

    setLoading(false);
  };

  useMount(() => {
    if (open) validate();
  });

  if (!job) return null;

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent
        data-testid={getTestId("dialog", "job.release")}
        size={
          hasOutsideOperations && eachOutsideOperationHasASupplier
            ? "large"
            : "medium"
        }
      >
        <ModalHeader>
          <ModalTitle>
            <Trans>Release Job</Trans> {job?.jobId}
          </ModalTitle>
        </ModalHeader>
        {loading ? (
          <ModalBody>
            <div className="flex flex-col h-[118px] w-full items-center justify-center gap-2">
              <Spinner className="size-8" />
              <p className="text-sm">
                <Trans>Validating job...</Trans>
              </p>
            </div>
          </ModalBody>
        ) : (
          <>
            <ModalBody>
              <VStack>
                {missingOperationAssemblies.length === 0 &&
                  missingStorageUnits.length === 0 &&
                  !(strictAtJobLocation && storageUnitCheckFailed) &&
                  eachOutsideOperationHasASupplier && (
                    <p className="text-sm">
                      <Trans>
                        Are you sure you want to release this job? It will
                        become available to the shop floor, and drive purchasing
                        and production.
                      </Trans>
                    </p>
                  )}
                {hasOutsideOperations && eachOutsideOperationHasASupplier && (
                  <>
                    <Alert>
                      <LuShoppingCart />
                      <AlertTitle>
                        <Trans>Purchase orders required</Trans>
                      </AlertTitle>
                      <AlertDescription>
                        <Trans>
                          A new purchase order will be created for each
                          supplier. Alternatively, you can choose an existing
                          draft purchase order for the supplier to add the
                          outside operations to.
                        </Trans>
                      </AlertDescription>
                    </Alert>
                    {outsideOperationChoices.length > 0 && (
                      <div className="flex flex-col gap-2 w-full">
                        <p className="text-sm text-muted-foreground">
                          <Trans>
                            These operations use a process with multiple
                            suppliers. Choose a supplier for each.
                          </Trans>
                        </p>
                        {outsideOperationChoices.map((operation) => (
                          <div
                            key={operation.id}
                            className="flex justify-between items-center gap-4 text-sm rounded-lg border p-4 w-full"
                          >
                            <span className="font-medium">
                              {operation.description}
                            </span>
                            <Select
                              aria-label={t`Supplier process for ${operation.description}`}
                              size="sm"
                              value={
                                selectedSupplierProcessByOperationId[
                                  operation.id
                                ] ?? ""
                              }
                              options={operation.options.map((option) => ({
                                value: option.supplierProcessId,
                                label:
                                  suppliers.find(
                                    (s) => s.id === option.supplierId
                                  )?.name ?? option.supplierId
                              }))}
                              onChange={(value) => {
                                const next = {
                                  ...selectedSupplierProcessByOperationId,
                                  [operation.id]: value as string
                                };
                                setSelectedSupplierProcessByOperationId(next);
                                validate(next);
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                    {Object.entries(selectedPurchaseOrdersBySupplierId).map(
                      ([supplierId, purchaseOrderId]) => {
                        const purchaseOrders =
                          existingPurchaseOrdersBySupplierId[supplierId] ?? [];
                        const supplierName =
                          suppliers.find((s) => s.id === supplierId)?.name ??
                          "";
                        return (
                          <div
                            key={supplierId}
                            className="flex justify-between items-center text-sm rounded-lg border p-4 w-full"
                          >
                            <SupplierAvatar supplierId={supplierId} />

                            <Select
                              aria-label={t`Purchase order for ${supplierName}`}
                              size="sm"
                              value={purchaseOrderId}
                              isReadOnly={
                                !Array.isArray(purchaseOrders) ||
                                purchaseOrders.length === 0
                              }
                              options={[
                                {
                                  value: "new",
                                  label: "Create New"
                                },
                                ...purchaseOrders.map((po) => ({
                                  label: po.purchaseOrderId,
                                  value: po.id
                                }))
                              ]}
                              onChange={(value) => {
                                setSelectedPurchaseOrdersBySupplierId(
                                  (prev) => ({
                                    ...prev,
                                    [supplierId]: value
                                  })
                                );
                              }}
                            />
                          </div>
                        );
                      }
                    )}
                  </>
                )}
                {missingOperationAssemblies.length > 0 && (
                  <Alert variant="warning">
                    <LuTriangleAlert />
                    <AlertTitle>
                      <Trans>Missing Operations</Trans>
                    </AlertTitle>
                    <AlertDescription>
                      <Trans>
                        The following assemblies have no operations. Please
                        assign an operation to each before releasing.
                      </Trans>
                      <ul className="mt-2 list-disc pl-4 space-y-1">
                        {[...missingOperationAssemblies]
                          .sort((a, b) =>
                            a.bomId.localeCompare(b.bomId, undefined, {
                              numeric: true
                            })
                          )
                          .map((assembly) => (
                            <li key={assembly.bomId}>
                              <span className="font-medium">
                                {assembly.bomId}
                              </span>{" "}
                              — {assembly.description}
                            </li>
                          ))}
                      </ul>
                    </AlertDescription>
                  </Alert>
                )}
                {strictAtJobLocation && storageUnitCheckFailed && (
                  <Alert variant="destructive">
                    <LuTriangleAlert />
                    <AlertTitle>
                      <Trans>Storage Units Not Checked</Trans>
                    </AlertTitle>
                    <AlertDescription>
                      <Trans>
                        Could not check the storage units of this job's
                        materials. Close this dialog and open it again to try
                        again.
                      </Trans>
                    </AlertDescription>
                  </Alert>
                )}
                {missingStorageUnits.length > 0 && (
                  <Alert variant="warning">
                    <LuTriangleAlert />
                    <AlertTitle>
                      <Trans>Missing Storage Units</Trans>
                    </AlertTitle>
                    <AlertDescription>
                      <Trans>
                        Strict backflush is on. Set a Pull From storage unit on
                        these materials before releasing:
                      </Trans>
                      <ul className="mt-2 list-disc pl-4 space-y-1 max-h-48 overflow-y-auto">
                        {missingStorageUnits.map((material) => (
                          <li key={material.id}>{material.description}</li>
                        ))}
                      </ul>
                    </AlertDescription>
                  </Alert>
                )}
                {!eachOutsideOperationHasASupplier && hasOutsideOperations && (
                  <Alert variant="warning">
                    <LuTriangleAlert />
                    <AlertTitle>
                      <Trans>Missing Suppliers</Trans>
                    </AlertTitle>
                    <AlertDescription>
                      <Trans>
                        There are outside operations associated with this job
                        that have no suppliers. Please assign a supplier to each
                        outside operation before releasing it.
                      </Trans>
                    </AlertDescription>
                  </Alert>
                )}
              </VStack>
            </ModalBody>

            <ModalFooter>
              <Button variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Button
                data-testid={getTestId("action", "submit")}
                isLoading={release.isPending}
                isDisabled={
                  release.isPending ||
                  missingOperationAssemblies.length > 0 ||
                  missingStorageUnits.length > 0 ||
                  (strictAtJobLocation && storageUnitCheckFailed) ||
                  !eachOutsideOperationHasASupplier
                }
                onClick={() => {
                  release.submit(job.id!, {
                    purchaseOrdersBySupplierId:
                      selectedPurchaseOrdersBySupplierId,
                    supplierProcessByOperationId:
                      selectedSupplierProcessByOperationId
                  });
                  onClose();
                }}
              >
                <Trans>Release Job</Trans>
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

function JobCancelModal({
  open = true,
  job,
  onClose,
  cancel
}: {
  open?: boolean;
  job?: Job;
  cancel: ReturnType<typeof useAction<typeof cancelAction>>;
  onClose: () => void;
}) {
  if (!job) return null;

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent data-testid={getTestId("dialog", "job.cancel")}>
        <ModalHeader>
          <ModalTitle>
            <Trans>Cancel</Trans> {job?.jobId}
          </ModalTitle>
        </ModalHeader>
        <ModalBody>
          <Trans>
            Are you sure you want to cancel this job? It will no longer be
            available on the shop floor.
          </Trans>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Don't Cancel</Trans>
          </Button>
          <Button
            data-testid={getTestId("action", "submit")}
            variant="destructive"
            isLoading={cancel.isPending}
            isDisabled={cancel.isPending}
            onClick={() => {
              cancel.submit(null, {
                method: "post",
                action: path.to.jobCancel(job.id!)
              });
              onClose();
            }}
          >
            <Trans>Cancel Job</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

type RunningTimers = Extract<
  Awaited<ReturnType<typeof statusAction>>,
  { runningTimers: unknown }
>["runningTimers"];

function JobPauseModal({
  open,
  job,
  timers,
  onClose,
  pause
}: {
  open: boolean;
  job?: Job;
  timers: RunningTimers;
  onClose: () => void;
  pause: ReturnType<typeof useAction<typeof statusAction>>;
}) {
  if (!job) return null;
  // A batch's shared timer covers other jobs' operations: the pause leaves it.
  const stopping = timers.filter((timer) => !timer.jobOperationBatchId);
  const batched = timers.filter((timer) => timer.jobOperationBatchId);
  const stoppingCount = stopping.length;
  const sensorStopping = stopping.some(isSensorTimer);

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Pause</Trans> {job.jobId}
          </ModalTitle>
        </ModalHeader>
        <ModalBody>
          <VStack spacing={2}>
            {stoppingCount > 0 && (
              <Alert variant="warning">
                <LuTriangleAlert />
                <AlertTitle>
                  <Plural
                    value={stoppingCount}
                    one="# running timer will stop"
                    other="# running timers will stop"
                  />
                </AlertTitle>
                <AlertDescription>
                  <Trans>
                    Time logged so far will be saved. Operators won't be able to
                    log more time on this job until it's resumed.
                  </Trans>
                  {sensorStopping && (
                    <>
                      {" "}
                      <Trans>
                        While the job is paused, the machine's run time will go
                        to Unattributed Time.
                      </Trans>
                    </>
                  )}
                </AlertDescription>
              </Alert>
            )}
            {stopping.map((timer) => (
              <RunningTimerRow key={timer.id} timer={timer} />
            ))}
            {batched.length > 0 && (
              <>
                <p className="text-sm text-muted-foreground pt-2">
                  <Trans>
                    Batch timers will keep running: a batch covers other jobs
                    too.
                  </Trans>
                </p>
                {batched.map((timer) => (
                  <RunningTimerRow key={timer.id} timer={timer} />
                ))}
              </>
            )}
          </VStack>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Don't Pause</Trans>
          </Button>
          <Button
            isLoading={pause.state !== "idle"}
            isDisabled={pause.state !== "idle"}
            onClick={() => {
              pause.submit(
                { status: "Paused", stopRunningTimers: "true" },
                { method: "post", action: path.to.jobStatus(job.id!) }
              );
            }}
          >
            <Trans>Pause Job</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function RunningTimerRow({ timer }: { timer: RunningTimers[number] }) {
  const { t } = useLingui();
  const typeLabel =
    timer.type === "Setup"
      ? t`Setup`
      : timer.type === "Machine"
        ? t`Machine`
        : t`Labor`;
  return (
    <HStack
      className="w-full justify-between rounded-md border border-border px-3 py-2"
      spacing={4}
    >
      <VStack spacing={0} className="min-w-0">
        {/* A new tab, so the confirmation stays open. */}
        <a
          href={path.to.external.mesJobOperation(timer.jobOperationId)}
          target="_blank"
          rel="noreferrer"
          className="text-sm font-medium truncate hover:underline"
        >
          {timer.jobOperation?.description}
        </a>
        <span className="text-xs text-muted-foreground truncate">
          {typeLabel}
          {timer.workCenter?.name ? ` · ${timer.workCenter.name}` : null}
          {" · "}
          <DateTime value={timer.startTime} />
        </span>
      </VStack>
      <div className="shrink-0">
        {isSensorTimer(timer) ? (
          <span className="text-xs text-muted-foreground">
            <Trans>Sensor</Trans>
          </span>
        ) : (
          <EmployeeAvatar employeeId={timer.employeeId} />
        )}
      </div>
    </HStack>
  );
}

/** A machine sensor's time: the OEE sync writes it as the system user. */
function isSensorTimer(timer: RunningTimers[number]) {
  return timer.type === "Machine" && timer.createdBy === "system";
}

function JobExpediteModal({
  open = true,
  job,
  onClose,
  fetcher
}: {
  open?: boolean;
  job?: Job;
  fetcher: FetcherWithComponents<{
    expedite: {
      projectedCompletionAt: string | null;
      cause: string | null;
    } | null;
  }>;
  onClose: () => void;
}) {
  const { t } = useLingui();

  if (!job) return null;

  const loading = fetcher.state !== "idle";
  const expedite = fetcher.data?.expedite;

  const currentProjection = job.projectedCompletionAt
    ? formatDate(job.projectedCompletionAt.slice(0, 10))
    : null;
  const bestCaseProjection = expedite?.projectedCompletionAt
    ? formatDate(expedite.projectedCompletionAt.slice(0, 10))
    : null;

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Best case</Trans> {job.jobId}
          </ModalTitle>
          <ModalDescription>
            <Trans>
              Projected completion if this job jumped to the front of its
              location's schedule. Nothing is saved.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          {loading ? (
            <div className="flex flex-col h-[118px] w-full items-center justify-center gap-2">
              <Spinner className="size-8" />
              <p className="text-sm">
                <Trans>Calculating best case…</Trans>
              </p>
            </div>
          ) : expedite ? (
            <VStack spacing={4}>
              <div className="flex items-center justify-between w-full text-sm">
                <span className="text-muted-foreground">
                  <Trans>Current projection</Trans>
                </span>
                <span className="font-medium">
                  {currentProjection ?? t`Not scheduled`}
                </span>
              </div>
              <div className="flex items-center justify-between w-full text-sm">
                <span className="text-muted-foreground">
                  <Trans>Best case projection</Trans>
                </span>
                <span className="font-medium">
                  {bestCaseProjection ?? t`Not scheduled`}
                </span>
              </div>
              {expedite.cause && (
                <Alert>
                  <LuTriangleAlert />
                  <AlertTitle>
                    <Trans>Bottleneck</Trans>
                  </AlertTitle>
                  <AlertDescription>{expedite.cause}</AlertDescription>
                </Alert>
              )}
            </VStack>
          ) : (
            <p className="text-sm text-muted-foreground">
              <Trans>No forecast available for this job.</Trans>
            </p>
          )}
        </ModalBody>
        <ModalFooter>
          <Button onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/**
 * The currency of each supplier the job's outside operations can go to, or
 * null when the read fails. The server reads them: viewing a supplier takes
 * Purchasing, and a planner who sees the orders through Receipts or Purchase
 * Invoices may not have it. Cached by URL, so picking another supplier in the
 * dialog does not read them again.
 */
async function getJobSupplierCurrencies(
  jobId: string
): Promise<{ id: string; currencyCode: string | null }[] | null> {
  try {
    const body = await cachedApiQuery<{
      currencies: { id: string; currencyCode: string | null }[];
    }>(path.to.api.jobSupplierCurrencies(jobId));
    return body.currencies;
  } catch {
    return null;
  }
}

// What the job has received as of now, from api+/production.job.$jobId.receipts.
// A failed or incomplete read disables submission until the dialog reopens.
async function getJobReceipts(
  jobId: string
): Promise<JobReceiptSnapshot | null> {
  try {
    const response = await fetch(path.to.api.jobReceipts(jobId), {
      cache: "no-store"
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      receipts: JobReceiptSnapshot | null;
    };
    return body.receipts?.tracking && body.receipts.receiptPreview
      ? body.receipts
      : null;
  } catch {
    return null;
  }
}

function ReceiptHoldList({ holds }: { holds: JobReceiptSnapshot["holds"] }) {
  return (
    <div>
      <span>
        <Trans>On Hold</Trans>
      </span>
      <ul>
        {holds.map((unit) => (
          <li key={unit.id}>
            {unit.serial || unit.id} · {unit.issues.join(", ")}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The Complete dialog, and with `mode="receive"` the Receive finished units
 * dialog: the same receipt preview, read when the dialog opens, and the same
 * location and hold list. A completion ends work on the job; a receipt leaves
 * the job open and takes only what the final operations finished.
 */
function JobCompleteModal({
  open = true,
  job,
  onClose,
  fetcher,
  mode = "complete"
}: {
  open?: boolean;
  job?: Job;
  fetcher: FetcherWithComponents<unknown>;
  onClose: () => void;
  mode?: "complete" | "receive";
}) {
  const { carbon } = useCarbon();
  const [loading, setLoading] = useState(true);
  const { t } = useLingui();
  const [defaultStorageUnitId, setDefaultStorageUnitId] = useState<
    string | undefined
  >(undefined);

  const [quantityComplete, setQuantityComplete] = useState<number>(
    job?.quantityComplete ?? 0
  );
  const [hasTrackedQuantity, setHasTrackedQuantity] = useState<boolean>(false);
  // How the quantity is chosen for a serial job: the serials a completion
  // takes, units numbered as they are received, or locked.
  const [receiptSnapshot, setReceiptSnapshot] =
    useState<JobReceiptSnapshot | null>(null);
  const unitsOnHold = receiptSnapshot?.holds ?? [];
  const [serialChoice, setSerialChoice] = useState<SerialCompleteChoice>({
    mode: "locked"
  });
  const receivableSerials =
    serialChoice.mode === "serials" ? serialChoice.serials : null;
  const receivableUnitCount =
    serialChoice.mode === "serials"
      ? serialChoice.serials.length
      : serialChoice.mode === "numberOnReceipt"
        ? serialChoice.receivableCount
        : null;
  // The completed quantity is cumulative; this much was already received.
  // Refreshed when the dialog opens, since the route's job may be stale.
  const [priorReceivedQuantity, setPriorReceivedQuantity] = useState<number>(
    job?.quantityReceivedToInventory ?? 0
  );
  const previewUnits = receivableSerials?.slice(
    0,
    Math.max(quantityComplete - priorReceivedQuantity, 0)
  );
  const tracking = receiptSnapshot?.tracking;
  const receivesOutput = receiptHasTrackedOutput(tracking);
  const waitingOnRework =
    tracking?.hasEarlySerialReceipt &&
    tracking.trackedEntities.some((unit) => unit.inRework);
  const waitingOnQuality =
    tracking && isSerialReceiptBlockedByHolds(tracking, quantityComplete);
  const confirmation = getReceiptConfirmation(receiptSnapshot, previewUnits);
  const minimumQuantityComplete =
    tracking?.itemTrackingType !== "Non-Inventory" ? priorReceivedQuantity : 0;

  // Leftover handling state
  const [leftoverAction, setLeftoverAction] = useState<
    "ship" | "receive" | "split" | "discard" | undefined
  >(undefined);
  const [leftoverShipQuantity, setLeftoverShipQuantity] = useState<number>(0);
  const [leftoverReceiveQuantity, setLeftoverReceiveQuantity] =
    useState<number>(0);

  const makeToOrder = !!tracking?.salesOrderId && !!tracking.salesOrderLineId;
  const completesToFixedAsset = !!(
    tracking?.fixedAssetClassId || tracking?.fixedAssetId
  );
  const receivesToInventory =
    receivesOutput && !completesToFixedAsset && !makeToOrder;
  const jobQuantity = tracking?.quantity ?? 0;
  const leftoverQuantity = Math.max(0, quantityComplete - jobQuantity);
  const hasLeftover = leftoverQuantity > 0;
  // Serial units are received one at a time; the database refuses a fraction.
  const hasFractionalSerialQuantity =
    serialChoice.mode !== "locked" &&
    Number.isFinite(quantityComplete) &&
    !Number.isInteger(quantityComplete);

  const getJobData = async () => {
    if (!carbon) return;
    const receipts = await getJobReceipts(job?.id!);
    const tracking = receipts?.tracking;
    const pickMethod = tracking?.locationId
      ? await carbon
          .from("pickMethod")
          .select("defaultStorageUnitId")
          .eq("locationId", tracking.locationId)
          .eq("itemId", tracking.itemId)
          .maybeSingle()
      : null;
    setReceiptSnapshot(receipts);
    const currentReceivedQuantity =
      receipts?.quantityReceivedToInventory ??
      job?.quantityReceivedToInventory ??
      0;
    const completion = receipts && getTrackedReceiptQuantity(receipts);
    if (completion) {
      setSerialChoice(completion.choice);
      setHasTrackedQuantity(completion.choice.mode === "locked");
      setQuantityComplete(completion.quantity);
    } else if (tracking && tracking.itemTrackingType !== "Non-Inventory") {
      // The shop floor can report less than an earlier receipt took, and the
      // database refuses a completion below what the job received.
      setQuantityComplete((quantity) =>
        Math.max(quantity, currentReceivedQuantity)
      );
    }

    setPriorReceivedQuantity(currentReceivedQuantity);

    flushSync(() => {
      setDefaultStorageUnitId(
        pickMethod?.data?.defaultStorageUnitId ?? undefined
      );
    });

    setLoading(false);
  };

  useMount(() => {
    if (!job || !open) return;
    getJobData();
  });

  // Update leftover quantities when action changes
  const handleLeftoverActionChange = (
    action: "ship" | "receive" | "split" | "discard"
  ) => {
    setLeftoverAction(action);
    if (action === "ship") {
      setLeftoverShipQuantity(leftoverQuantity);
      setLeftoverReceiveQuantity(0);
    } else if (action === "receive") {
      setLeftoverShipQuantity(0);
      setLeftoverReceiveQuantity(leftoverQuantity);
    } else if (action === "split") {
      // Default to half and half, user can adjust
      const halfQty = Math.floor(leftoverQuantity / 2);
      setLeftoverShipQuantity(halfQty);
      setLeftoverReceiveQuantity(leftoverQuantity - halfQty);
    } else {
      setLeftoverShipQuantity(0);
      setLeftoverReceiveQuantity(0);
    }
  };

  if (!job) return null;

  return (
    <Modal open={open} onOpenChange={onClose}>
      <ModalContent
        size={mode === "complete" && hasLeftover ? "large" : "medium"}
      >
        {loading ? (
          <ModalBody>
            <div className="flex flex-col h-[118px] w-full items-center justify-center gap-2">
              <Spinner className="size-8" />
            </div>
          </ModalBody>
        ) : mode === "receive" ? (
          <JobReceiveForm
            job={job}
            // An early receipt sent without its own hash is not checked for
            // a job that changed since: such a snapshot counts as not loaded.
            receipts={
              receiptSnapshot?.earlyReceiptPreview ? receiptSnapshot : null
            }
            defaultStorageUnitId={defaultStorageUnitId}
            fetcher={fetcher}
            onClose={onClose}
          />
        ) : (
          <ValidatedForm
            data-testid={getTestId("form", "job.complete")}
            method="post"
            action={path.to.jobComplete(job.id!)}
            validator={jobCompleteValidator}
            onSubmit={onClose}
            defaultValues={{
              quantityComplete: jobQuantity,
              salesOrderId: tracking?.salesOrderId ?? undefined,
              salesOrderLineId: tracking?.salesOrderLineId ?? undefined,
              locationId: tracking?.locationId ?? undefined,
              storageUnitId:
                tracking?.storageUnitId ?? defaultStorageUnitId ?? undefined
            }}
            fetcher={fetcher}
          >
            <ModalHeader>
              {/* A job that completes to a fixed asset never enters
                  inventory, so it reads like a make to order job. */}
              <ModalTitle>
                {!receivesToInventory
                  ? t`Complete Job`
                  : t`Receive ${job.jobId} to Inventory`}
              </ModalTitle>
              <ModalDescription>
                {!receivesToInventory
                  ? t`This job will no longer be available on the shop floor.`
                  : t`This job will be received to inventory. It will no longer be available on the shop floor.`}
              </ModalDescription>
            </ModalHeader>
            {confirmation && (
              <>
                <Hidden
                  name="expectedReceiptPreview"
                  value={confirmation.expectedReceiptPreview}
                />
                {confirmation.expectedUnitIds && (
                  <Hidden
                    name="expectedUnitIds"
                    value={JSON.stringify(confirmation.expectedUnitIds)}
                  />
                )}
              </>
            )}
            <Hidden name="salesOrderId" />
            <Hidden name="salesOrderLineId" />
            <Hidden name="leftoverAction" value={leftoverAction} />
            <Hidden
              name="leftoverShipQuantity"
              value={leftoverShipQuantity.toString()}
            />
            <Hidden
              name="leftoverReceiveQuantity"
              value={leftoverReceiveQuantity.toString()}
            />
            {!receivesToInventory && (
              <>
                <Hidden name="locationId" />
                <Hidden name="storageUnitId" />
              </>
            )}
            <ModalBody>
              <VStack spacing={4}>
                {!receiptSnapshot && (
                  <Alert variant="warning">
                    <LuTriangleAlert />
                    <AlertTitle>
                      <Trans>
                        Could not load the receipt preview. Reopen the Complete
                        dialog to try again.
                      </Trans>
                    </AlertTitle>
                  </Alert>
                )}
                {completesToFixedAsset ? (
                  <p className="text-sm text-muted-foreground">
                    {tracking?.fixedAssetClassId
                      ? t`Completes to fixed asset class ${tracking?.fixedAssetClassId}`
                      : t`Sweeps cost to asset ${tracking?.fixedAssetId ?? ""}`}
                  </p>
                ) : (
                  receivesToInventory && (
                    <>
                      <Location
                        name="locationId"
                        label={t`Location`}
                        isReadOnly
                      />
                      <StorageUnit
                        name="storageUnitId"
                        locationId={tracking?.locationId ?? undefined}
                        label={t`Storage Unit`}
                      />
                    </>
                  )
                )}
                <NumberControlled
                  name="quantityComplete"
                  label={t`Quantity Completed`}
                  value={quantityComplete}
                  onChange={(value) => setQuantityComplete(value)}
                  // As the Receive field: at fewer decimals than a receipt
                  // has, the quantity already received would not be kept.
                  formatOptions={INPUT_FORMAT.quantity}
                  isDisabled={hasTrackedQuantity}
                  minValue={minimumQuantityComplete}
                  maxValue={
                    receivableUnitCount !== null
                      ? priorReceivedQuantity + receivableUnitCount
                      : undefined
                  }
                  helperText={
                    hasTrackedQuantity
                      ? t`Quantity is derived from completed serials/batches in MES and cannot be edited.`
                      : hasFractionalSerialQuantity
                        ? t`Serial-tracked jobs must be completed in whole units.`
                        : undefined
                  }
                />

                {priorReceivedQuantity > 0 &&
                  !waitingOnQuality &&
                  !waitingOnRework &&
                  quantityComplete === priorReceivedQuantity && (
                    <span className="text-sm text-muted-foreground w-full">
                      <Trans>
                        This quantity is already received. Completing the job
                        receives nothing more.
                      </Trans>
                    </span>
                  )}

                {hasTrackedQuantity &&
                  !(quantityComplete > 0) &&
                  unitsOnHold.length === 0 && (
                    <Alert variant="warning">
                      <LuTriangleAlert />
                      <AlertTitle>
                        <Trans>Nothing completed in MES yet</Trans>
                      </AlertTitle>
                      <AlertDescription>
                        <Trans>
                          Complete serials/batches in MES before completing this
                          job, or mark every operation Done to complete it
                          automatically.
                        </Trans>
                      </AlertDescription>
                    </Alert>
                  )}

                {receivesOutput &&
                  serialChoice.mode === "numberOnReceipt" &&
                  quantityComplete > priorReceivedQuantity &&
                  !hasFractionalSerialQuantity && (
                    <span className="text-sm text-muted-foreground w-full">
                      <Trans>
                        Serial numbers are drawn when the units are received.
                      </Trans>
                    </span>
                  )}

                {waitingOnRework && (
                  <Alert variant="warning">
                    <LuTriangleAlert />
                    <AlertTitle>
                      <Trans>
                        Finish serial rework before completing this job.
                      </Trans>
                    </AlertTitle>
                  </Alert>
                )}

                {unitsOnHold.length > 0 && (
                  <Alert variant="warning">
                    <LuTriangleAlert />
                    <AlertTitle>
                      <Trans>Units excluded from this receipt</Trans>
                    </AlertTitle>
                    <AlertDescription>
                      <ReceiptHoldList holds={unitsOnHold} />
                      {waitingOnQuality && tracking?.hasEarlySerialReceipt && (
                        <Trans>
                          Resolve the open holds before completing this job with
                          no additional receipt.
                        </Trans>
                      )}
                    </AlertDescription>
                  </Alert>
                )}

                {receivesOutput &&
                  receivableSerials &&
                  quantityComplete > priorReceivedQuantity &&
                  !hasFractionalSerialQuantity && (
                    <VStack spacing={1} className="w-full">
                      <span className="text-xs text-muted-foreground">
                        <Trans>Serial numbers received</Trans>
                      </span>
                      <span className="text-sm">
                        {previewUnits
                          ?.map((unit) => unit.readableId)
                          .join(", ")}
                      </span>
                    </VStack>
                  )}

                {hasLeftover && (
                  <>
                    <Alert>
                      <LuBlocks />
                      <AlertTitle>
                        <Trans>Leftover Parts Detected</Trans>
                      </AlertTitle>
                      <AlertDescription>
                        {t`You completed ${leftoverQuantity} more 
                        ${leftoverQuantity === 1 ? "part" : "parts"} than the
                        ordered quantity of ${jobQuantity}. What would you like
                        to do with the extra parts?`}
                      </AlertDescription>
                    </Alert>

                    <div className="grid grid-cols-2 gap-2 w-full">
                      {makeToOrder && (
                        <Button
                          variant={
                            leftoverAction === "ship" ? "primary" : "secondary"
                          }
                          onClick={() => handleLeftoverActionChange("ship")}
                          type="button"
                          className="h-auto py-3"
                        >
                          <VStack spacing={1}>
                            <span>
                              <Trans>Ship to Customer</Trans>
                            </span>
                            <span className="text-xs opacity-70">
                              <Trans>Include extra parts in shipment</Trans>
                            </span>
                          </VStack>
                        </Button>
                      )}
                      <Button
                        variant={
                          leftoverAction === "receive" ? "primary" : "secondary"
                        }
                        onClick={() => handleLeftoverActionChange("receive")}
                        type="button"
                        className="h-auto py-3"
                      >
                        <VStack spacing={1}>
                          <span>
                            <Trans>Receive to Inventory</Trans>
                          </span>
                          <span className="text-xs opacity-70">
                            <Trans>Add to stock for future use</Trans>
                          </span>
                        </VStack>
                      </Button>
                      {makeToOrder && (
                        <Button
                          variant={
                            leftoverAction === "split" ? "primary" : "secondary"
                          }
                          onClick={() => handleLeftoverActionChange("split")}
                          type="button"
                          className="h-auto py-3"
                        >
                          <VStack spacing={1}>
                            <span>
                              <Trans>Split</Trans>
                            </span>
                            <span className="text-xs opacity-70">
                              <Trans>Ship some, stock some</Trans>
                            </span>
                          </VStack>
                        </Button>
                      )}
                      <Button
                        variant={
                          leftoverAction === "discard" ? "primary" : "secondary"
                        }
                        onClick={() => handleLeftoverActionChange("discard")}
                        type="button"
                        className="h-auto py-3"
                      >
                        <VStack spacing={1}>
                          <span>
                            <Trans>Discard</Trans>
                          </span>
                          <span className="text-xs opacity-70">
                            <Trans>No action needed</Trans>
                          </span>
                        </VStack>
                      </Button>
                    </div>

                    {leftoverAction === "split" && (
                      <HStack className="w-full">
                        <div className="flex-1">
                          <NumberControlled
                            name="leftoverShipQuantity"
                            label={t`Ship to Customer`}
                            value={leftoverShipQuantity}
                            onChange={(value) => {
                              const shipQty = Math.min(value, leftoverQuantity);
                              setLeftoverShipQuantity(shipQty);
                              setLeftoverReceiveQuantity(
                                leftoverQuantity - shipQty
                              );
                            }}
                            minValue={0}
                            maxValue={leftoverQuantity}
                          />
                        </div>
                        <div className="flex-1">
                          <NumberControlled
                            name="leftoverReceiveQuantity"
                            label={t`Receive to Inventory`}
                            value={leftoverReceiveQuantity}
                            onChange={(value) => {
                              const receiveQty = Math.min(
                                value,
                                leftoverQuantity
                              );
                              setLeftoverReceiveQuantity(receiveQty);
                              setLeftoverShipQuantity(
                                leftoverQuantity - receiveQty
                              );
                            }}
                            minValue={0}
                            maxValue={leftoverQuantity}
                          />
                        </div>
                      </HStack>
                    )}
                  </>
                )}
              </VStack>
            </ModalBody>
            <ModalFooter>
              <Button variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>

              <Button
                data-testid={getTestId("action", "submit")}
                type="submit"
                isDisabled={
                  !receiptSnapshot ||
                  waitingOnQuality ||
                  waitingOnRework ||
                  (hasLeftover && !leftoverAction) ||
                  // Completing a stocked item at zero receives nothing and
                  // consumes nothing; the database refuses it as well.
                  (tracking?.itemTrackingType !== "Non-Inventory" &&
                    !(quantityComplete > 0)) ||
                  hasFractionalSerialQuantity
                }
              >
                <Trans>Complete Job</Trans>
              </Button>
            </ModalFooter>
          </ValidatedForm>
        )}
      </ModalContent>
    </Modal>
  );
}

type EarlyReceiptConfirmation = NonNullable<
  ReturnType<typeof getEarlyReceiptConfirmation>
>;

/** The preview the Receive finished units form posts for the server to check. */
function JobReceiveConfirmation({
  confirmation
}: {
  confirmation: EarlyReceiptConfirmation;
}) {
  return (
    <>
      <Hidden
        name="quantityComplete"
        value={String(confirmation.quantityComplete)}
      />
      <Hidden
        name="expectedReceiptPreview"
        value={confirmation.expectedReceiptPreview}
      />
      {confirmation.units && (
        <Hidden
          name="expectedUnitIds"
          value={JSON.stringify(confirmation.units.map((unit) => unit.id))}
        />
      )}
    </>
  );
}

/**
 * Why the job has nothing to receive early. A refused quantity has no notice:
 * the field's own text says what is ready.
 */
function JobReceiveRefusal({
  refusal
}: {
  refusal: EarlyReceiptRefusal | null;
}) {
  switch (refusal) {
    case "notOffered":
      return (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>
            <Trans>Use Complete for this job</Trans>
          </AlertTitle>
          <AlertDescription>
            <Trans>
              The output of this job is received when the job is completed.
            </Trans>
          </AlertDescription>
        </Alert>
      );
    case "unattributablePrior":
      return (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>
            <Trans>Use Complete for this job</Trans>
          </AlertTitle>
          <AlertDescription>
            <Trans>
              An earlier receipt was recorded before the units had serial
              numbers, so the finished units cannot be matched to it. Complete
              the job to receive the rest.
            </Trans>
          </AlertDescription>
        </Alert>
      );
    case "inconsistent":
      return (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>
            <Trans>
              The serial records of the final operations do not match their
              quantities
            </Trans>
          </AlertTitle>
          <AlertDescription>
            <Trans>
              Correct the completed quantities or serial numbers on the final
              operations, then open this dialog again.
            </Trans>
          </AlertDescription>
        </Alert>
      );
    case "nothingFinished":
      return (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>
            <Trans>No finished units ready to receive</Trans>
          </AlertTitle>
          <AlertDescription>
            <Trans>
              Only good output reported at the final operation can be received
              while the job stays open. Report it first, or use Complete to
              finish the job.
            </Trans>
          </AlertDescription>
        </Alert>
      );
    default:
      return null;
  }
}

/**
 * Where the units go. As in the Complete dialog, a make to order job receives
 * where the job says, so its fields are posted and not shown.
 */
function JobReceiveStorage({
  tracking
}: {
  tracking: JobReceiptSnapshot["tracking"] | undefined;
}) {
  const { t } = useLingui();
  if (!tracking || (tracking.salesOrderId && tracking.salesOrderLineId)) {
    return (
      <>
        <Hidden name="locationId" />
        <Hidden name="storageUnitId" />
      </>
    );
  }
  return (
    <>
      <Location name="locationId" label={t`Location`} isReadOnly />
      <StorageUnit
        name="storageUnitId"
        locationId={tracking.locationId ?? undefined}
        label={t`Storage Unit`}
      />
    </>
  );
}

function JobReceiveQuantity({
  receipts,
  summary,
  value,
  onChange
}: {
  receipts: JobReceiptSnapshot | null;
  summary: EarlyReceiptSummary | null;
  value: number;
  onChange: (value: number) => void;
}) {
  const { t } = useLingui();
  const formatQuantity = useQuantityFormatter();
  const maxReceive = summary?.maxReceive ?? 0;
  const readyQuantity = formatQuantity(maxReceive);
  const receivedQuantity = formatQuantity(summary?.priorReceived ?? 0);
  const jobQuantity = formatQuantity(receipts?.tracking?.quantity ?? 0);
  const hasFractionalSerialQuantity =
    summary?.tracking === "serial" &&
    Number.isFinite(value) &&
    !Number.isInteger(value);

  return (
    <NumberControlled
      name="quantityToReceive"
      label={t`Quantity to Receive`}
      value={value}
      onChange={onChange}
      // The person always states it, though the action reads the total.
      isRequired
      // No minimum, maximum or step: with one, the field changes what was
      // typed to fit it, and the dialog receives that instead.
      formatOptions={INPUT_FORMAT.quantity}
      isDisabled={!(maxReceive > 0)}
      helperText={
        hasFractionalSerialQuantity
          ? t`Serial-tracked jobs must be received in whole units.`
          : receipts
            ? t`Ready to receive: ${readyQuantity}. Already received: ${receivedQuantity} of ${jobQuantity}.`
            : undefined
      }
    />
  );
}

/** The serials this receipt takes. An untracked job names none. */
function JobReceiveSerials({
  units
}: {
  units: EarlyReceiptConfirmation["units"] | undefined;
}) {
  if (!units?.length) return null;
  return (
    <VStack spacing={1} className="w-full">
      <span className="text-xs text-muted-foreground">
        <Trans>Serial numbers received</Trans>
      </span>
      <span className="text-sm">
        {units.map((unit) => unit.readableId ?? unit.id).join(", ")}
      </span>
    </VStack>
  );
}

/**
 * The Receive finished units form. It shows this receipt's part and posts the
 * job's cumulative total, with the hash and the serials of the preview it
 * showed, so the server refuses a receipt the job has moved past.
 */
function JobReceiveForm({
  job,
  receipts,
  defaultStorageUnitId,
  fetcher,
  onClose
}: {
  job: Job;
  /** Null when the preview could not be read. */
  receipts: JobReceiptSnapshot | null;
  defaultStorageUnitId: string | undefined;
  fetcher: FetcherWithComponents<unknown>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const tracking = receipts?.tracking;
  const summary = receipts ? getEarlyReceiptSummary(receipts) : null;
  const maxReceive = summary?.maxReceive ?? 0;
  // Only what the person typed is state: until then the dialog offers
  // everything that is ready.
  const [enteredQuantity, setEnteredQuantity] = useState<number | null>(null);
  const quantityToReceive = enteredQuantity ?? maxReceive;
  const confirmation = receipts
    ? getEarlyReceiptConfirmation(receipts, quantityToReceive)
    : null;
  const refusal = getEarlyReceiptRefusal(summary, quantityToReceive);
  const unitsOnHold = receipts?.holds ?? [];

  return (
    <ValidatedForm
      data-testid={getTestId("form", "job.receive")}
      method="post"
      action={path.to.jobReceive(job.id!)}
      validator={jobReceiveValidator}
      onSubmit={onClose}
      defaultValues={{
        locationId: tracking?.locationId ?? undefined,
        storageUnitId:
          tracking?.storageUnitId ?? defaultStorageUnitId ?? undefined
      }}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>{t`Receive finished units`}</ModalTitle>
        <ModalDescription>
          {t`Receive finished units into inventory. The job and its operations stay open.`}
        </ModalDescription>
      </ModalHeader>
      {confirmation && <JobReceiveConfirmation confirmation={confirmation} />}
      <ModalBody>
        <VStack spacing={4}>
          {!receipts && (
            <Alert variant="warning">
              <LuTriangleAlert />
              <AlertTitle>
                <Trans>
                  Could not load the receipt preview. Reopen the Receive
                  finished units dialog to try again.
                </Trans>
              </AlertTitle>
            </Alert>
          )}
          <JobReceiveStorage tracking={tracking} />
          <JobReceiveQuantity
            receipts={receipts}
            summary={summary}
            value={quantityToReceive}
            onChange={setEnteredQuantity}
          />

          {receipts && <JobReceiveRefusal refusal={refusal} />}

          {unitsOnHold.length > 0 && (
            <Alert variant="warning">
              <LuTriangleAlert />
              <AlertTitle>
                <Trans>Units excluded from this receipt</Trans>
              </AlertTitle>
              <AlertDescription>
                <ReceiptHoldList holds={unitsOnHold} />
              </AlertDescription>
            </Alert>
          )}

          <JobReceiveSerials units={confirmation?.units} />
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          data-testid={getTestId("action", "submit")}
          type="submit"
          isDisabled={!receipts || refusal !== null}
        >
          <Trans>Receive finished units</Trans>
        </Button>
      </ModalFooter>
    </ValidatedForm>
  );
}
