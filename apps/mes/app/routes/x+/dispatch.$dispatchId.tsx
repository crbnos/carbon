// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { Database } from "@carbon/database";
import { Hidden, ValidatedForm } from "@carbon/form";
import {
  Button,
  ClientOnly,
  generateHTML,
  IconButton,
  isRichTextEmpty,
  type JSONContent,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  Status,
  useDisclosure
} from "@carbon/react";
import {
  completeButtonClass,
  ScreenHeaderAction,
  ScreenHeaderClock
} from "@carbon/shop-floor/ui";
import { groupBy } from "@carbon/utils/object";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { BsExclamationSquareFill } from "react-icons/bs";
import {
  LuCalendarClock,
  LuCheck,
  LuGauge,
  LuInbox,
  LuTimer,
  LuTriangleAlert,
  LuX
} from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { z } from "zod";
import { HighPriorityIcon } from "#/assets/icons/HighPriorityIcon";
import { LowPriorityIcon } from "#/assets/icons/LowPriorityIcon";
import { MediumPriorityIcon } from "#/assets/icons/MediumPriorityIcon";
import { DateTime } from "#/components";
import EmployeeAvatar from "#/components/EmployeeAvatar";
import { MaintenanceAddPartModal } from "#/components/MaintenanceDispatch";
import MaintenanceOeeImpact from "#/components/MaintenanceOeeImpact";
import MaintenanceSeverity from "#/components/MaintenanceSeverity";
import {
  WorkRecordChip,
  WorkRecordPane,
  WorkRecordSection,
  WorkRecordShell,
  WorkRecordStat,
  WorkRecordStats,
  WorkRecordList,
  WorkRecordListItem
} from "#/components/WorkRecord";
import {
  getActiveMaintenanceEventByEmployee,
  getMaintenanceDispatch,
  getMaintenanceDispatchEvents,
  getMaintenanceDispatchItems,
  getMaintenanceDispatchItemTrackedEntities,
  getWorkCenterReplacementParts
} from "#/services/maintenance.service";
import type {
  maintenanceDispatchPriority,
  maintenanceSeverity
} from "#/services/models";
import { useItems } from "#/stores";
import type { Handle } from "#/utils/handle";
import { recordMeta } from "#/utils/meta";
import { useQueueBack } from "#/utils/origin";
import { path } from "#/utils/path";

export const handle: Handle = {
  realtime: [
    { table: "maintenanceDispatch", column: "id", param: "dispatchId" }
  ]
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.dispatch?.maintenanceDispatchId, "Maintenance Dispatch");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorize(request, {});
  const { dispatchId } = params;

  if (!dispatchId) {
    throw new Error("Dispatch ID is required");
  }

  const [dispatch, events, items, activeEvent] = await Promise.all([
    getMaintenanceDispatch(client, dispatchId),
    getMaintenanceDispatchEvents(client, dispatchId),
    getMaintenanceDispatchItems(client, dispatchId),
    getActiveMaintenanceEventByEmployee(client, {
      dispatchId,
      employeeId: userId,
      companyId
    })
  ]);

  // Fetch replacement parts for the work center if available
  let replacementParts: Awaited<
    ReturnType<typeof getWorkCenterReplacementParts>
  >["data"] = [];
  if (dispatch.data?.workCenterId) {
    const parts = await getWorkCenterReplacementParts(
      client,
      dispatch.data.workCenterId
    );
    replacementParts = parts.data ?? [];
  }

  // Tracked entities for every item, in one read
  const trackedEntities = items.data?.length
    ? await getMaintenanceDispatchItemTrackedEntities(
        client,
        items.data.map((item) => item.id)
      )
    : null;
  const trackedEntitiesByItem = groupBy(
    trackedEntities?.data ?? [],
    (row) => row.maintenanceDispatchItemId
  );
  const itemTrackedEntities = Object.fromEntries(
    (items.data ?? []).map((item) => [
      item.id,
      trackedEntitiesByItem[item.id] ?? []
    ])
  );

  return {
    dispatch: dispatch.data,
    events: events.data ?? [],
    items: items.data ?? [],
    activeEvent: activeEvent.data,
    replacementParts,
    itemTrackedEntities,
    userId
  };
}

function getPriorityIcon(
  priority: (typeof maintenanceDispatchPriority)[number]
) {
  switch (priority) {
    case "Critical":
      return <BsExclamationSquareFill className="text-red-500 h-5 w-5" />;
    case "High":
      return <HighPriorityIcon className="h-5 w-5" />;
    case "Medium":
      return <MediumPriorityIcon className="h-5 w-5" />;
    case "Low":
      return <LowPriorityIcon className="h-5 w-5" />;
  }
}

type MaintenanceStatusProps = {
  status?: Database["public"]["Enums"]["maintenanceDispatchStatus"];
  className?: string;
};

function MaintenanceStatus({ status, className }: MaintenanceStatusProps) {
  switch (status) {
    case "Open":
      return (
        <Status color="gray" className={className}>
          {status}
        </Status>
      );
    case "Assigned":
      return (
        <Status color="yellow" className={className}>
          {status}
        </Status>
      );
    case "In Progress":
      return (
        <Status color="blue" className={className}>
          {status}
        </Status>
      );
    case "Completed":
      return (
        <Status color="green" className={className}>
          {status}
        </Status>
      );
    case "Cancelled":
      return (
        <Status color="red" className={className}>
          {status}
        </Status>
      );
    default:
      return null;
  }
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

const eventValidator = z.object({
  action: z.enum(["Start", "End", "Complete"]),
  dispatchId: z.string(),
  workCenterId: z.string().optional(),
  eventId: z.string().optional()
});

const deletePartValidator = z.object({
  action: z.literal("delete"),
  itemId: z.string().min(1, "Item is required")
});

export default function MaintenanceDetailRoute() {
  const { dispatch, events, items, activeEvent } =
    useLoaderData<typeof loader>();
  const { t } = useLingui();
  const back = useQueueBack("maintenance");
  const fetcher = useFetcher();
  const deleteFetcher = useFetcher();
  const addPartModal = useDisclosure();
  const [tab, setTab] = useState("work");
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [allItems] = useItems();

  // Create item options for the combobox
  const itemOptions = useMemo(() => {
    return allItems.map((item) => ({
      value: item.id,
      label: item.name,
      helper: item.readableIdWithRevision
    }));
  }, [allItems]);

  // Check if user has an active event on THIS dispatch
  const myActiveEvent = useMemo(() => {
    if (!activeEvent) return null;
    if (activeEvent.maintenanceDispatchId === dispatch?.id) {
      return activeEvent;
    }
    return null;
  }, [activeEvent, dispatch?.id]);

  const isWorking = !!myActiveEvent;
  const isCompleted = dispatch?.status === "Completed";
  const isBusy = fetcher.state !== "idle";

  // Calculate total time worked
  const totalDuration = useMemo(() => {
    return events.reduce((total, event) => {
      return total + (event.duration ?? 0);
    }, 0);
  }, [events]);

  if (!dispatch) {
    return (
      <div className="flex flex-col flex-1 items-center justify-center">
        <span className="text-muted-foreground">
          <Trans>Dispatch not found</Trans>
        </span>
      </div>
    );
  }

  const procedure = dispatch.procedure as {
    name: string;
    content: JSONContent | null;
  } | null;
  const hasProcedure =
    !!procedure?.content && !isRichTextEmpty(procedure.content);
  const hasDescription =
    !!dispatch.content && !isRichTextEmpty(dispatch.content as JSONContent);
  const priority =
    dispatch.priority as (typeof maintenanceDispatchPriority)[number];

  const submitComplete = () => {
    const formData = new FormData();
    formData.append("action", "Complete");
    formData.append("dispatchId", dispatch.id);
    formData.append("eventId", myActiveEvent?.id ?? "");
    fetcher.submit(formData, {
      method: "post",
      action: path.to.maintenanceEvent
    });
  };

  const completeAction = isCompleted ? null : (
    <ScreenHeaderAction
      tone="complete"
      icon={<LuCheck />}
      disabled={isBusy}
      onClick={() => setConfirmComplete(true)}
      className="max-md:hidden"
    >
      <Trans>Complete</Trans>
    </ScreenHeaderAction>
  );

  const clock = isCompleted ? null : (
    <ValidatedForm
      method="post"
      action={path.to.maintenanceEvent}
      validator={eventValidator}
      fetcher={fetcher}
      className="flex shrink-0"
      defaultValues={{
        action: isWorking ? "End" : "Start",
        dispatchId: dispatch.id,
        workCenterId: dispatch.workCenterId ?? undefined,
        eventId: myActiveEvent?.id
      }}
    >
      <Hidden name="dispatchId" value={dispatch.id} />
      <Hidden name="workCenterId" value={dispatch.workCenterId ?? ""} />
      <Hidden name="eventId" value={myActiveEvent?.id ?? ""} />
      <Hidden name="action" value={isWorking ? "End" : "Start"} />
      <ScreenHeaderClock
        type="submit"
        startTime={myActiveEvent?.startTime ?? null}
        baseMs={totalDuration * 1000}
        label={t`Labor`}
        disabled={isBusy}
      />
    </ValidatedForm>
  );

  return (
    <>
      <WorkRecordShell
        recordId={dispatch.maintenanceDispatchId}
        back={back}
        tabs={[
          { value: "work", label: <Trans>Work</Trans> },
          { value: "details", label: <Trans>Details</Trans> }
        ]}
        tab={tab}
        onTabChange={setTab}
        chips={
          // Planning facts: on Details, out of the technician's way.
          tab === "details" ? (
            <>
              <MaintenanceSeverity
                severity={
                  dispatch.severity as (typeof maintenanceSeverity)[number]
                }
              />
              <WorkRecordChip icon={<LuInbox />}>
                {dispatch.source}
              </WorkRecordChip>
              <WorkRecordChip
                className="shrink-0"
                icon={getPriorityIcon(priority)}
              >
                {priority}
              </WorkRecordChip>
              {dispatch.assignee && (
                <EmployeeAvatar employeeId={dispatch.assignee} size="xs" />
              )}
              {dispatch.suspectedFailureMode?.name && (
                <WorkRecordChip icon={<LuTriangleAlert />}>
                  {dispatch.suspectedFailureMode.name}
                </WorkRecordChip>
              )}
              {dispatch.maintenanceSchedule?.name && (
                <WorkRecordChip icon={<LuCalendarClock />}>
                  {dispatch.maintenanceSchedule.name}
                </WorkRecordChip>
              )}
            </>
          ) : null
        }
        title={dispatch.workCenter?.name}
        status={<MaintenanceStatus status={dispatch.status} />}
        actions={completeAction}
        clock={clock}
        bottomBar={
          isCompleted ? null : (
            <Button
              size="lg"
              leftIcon={<LuCheck />}
              isDisabled={isBusy}
              onClick={() => setConfirmComplete(true)}
              className={completeButtonClass}
            >
              <Trans>Complete</Trans>
            </Button>
          )
        }
      >
        {/* Work: what the technician acts on, in the order they need it. */}
        <WorkRecordPane value="work">
          {dispatch.takesWorkCenterOffline && !isCompleted && (
            <div className="mx-4 mt-4 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 lg:mx-6 dark:text-amber-300">
              <LuTriangleAlert className="size-4 shrink-0" />
              <Trans>This work takes the work center offline.</Trans>
            </div>
          )}
          {(hasDescription || dispatch.suspectedFailureMode?.name) && (
            <WorkRecordSection title={<Trans>Problem</Trans>}>
              {dispatch.suspectedFailureMode?.name && (
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    Suspected failure:{" "}
                    <span className="font-medium text-foreground">
                      {dispatch.suspectedFailureMode.name}
                    </span>
                  </Trans>
                </p>
              )}
              {/* generateHTML is empty on the server, and hydration keeps that
                  empty markup, so rich text renders on the client only. */}
              <ClientOnly fallback={null}>
                {() => (
                  <div
                    className="prose dark:prose-invert prose-sm max-w-none"
                    dangerouslySetInnerHTML={{
                      __html: generateHTML(
                        (dispatch.content ?? {}) as JSONContent
                      )
                    }}
                  />
                )}
              </ClientOnly>
            </WorkRecordSection>
          )}
          {hasProcedure && procedure && (
            <WorkRecordSection title={procedure.name}>
              <ClientOnly fallback={null}>
                {() => (
                  <div
                    className="prose dark:prose-invert prose-sm max-w-none"
                    dangerouslySetInnerHTML={{
                      __html: generateHTML(
                        (procedure.content ?? {}) as JSONContent
                      )
                    }}
                  />
                )}
              </ClientOnly>
            </WorkRecordSection>
          )}
          {(!isCompleted || items.length > 0) && (
            <WorkRecordSection
              title={
                isCompleted ? (
                  <Trans>Spare Parts Used</Trans>
                ) : (
                  <Trans>Spare Parts</Trans>
                )
              }
            >
              <WorkRecordList
                empty={<Trans>No spare parts added yet</Trans>}
                add={
                  isCompleted
                    ? undefined
                    : {
                        label: <Trans>Add part</Trans>,
                        onClick: addPartModal.onOpen
                      }
                }
              >
                {items.map((item) => (
                  <WorkRecordListItem
                    key={item.id}
                    title={item.item?.name}
                    meta={`${item.quantity} ${item.unitOfMeasureCode ?? ""}`}
                    action={
                      !isCompleted && (
                        <ValidatedForm
                          method="post"
                          action={path.to.maintenanceDispatchItem(dispatch.id)}
                          validator={deletePartValidator}
                          fetcher={deleteFetcher}
                        >
                          <Hidden name="action" value="delete" />
                          <Hidden name="itemId" value={item.id} />
                          <IconButton
                            type="submit"
                            aria-label={t`Remove part`}
                            size="lg"
                            variant="ghost"
                            icon={<LuX className="h-4 w-4" />}
                            isDisabled={deleteFetcher.state !== "idle"}
                          />
                        </ValidatedForm>
                      )
                    }
                  />
                ))}
              </WorkRecordList>
            </WorkRecordSection>
          )}
        </WorkRecordPane>

        {/* Details: the record's planning and history. */}
        <WorkRecordPane value="details">
          <WorkRecordStats>
            <WorkRecordStat
              title={<Trans>Time worked</Trans>}
              icon={<LuTimer />}
            >
              <span className="font-medium tabular-nums">
                {formatDuration(totalDuration)}
              </span>
            </WorkRecordStat>
            <WorkRecordStat title={<Trans>Impact</Trans>} icon={<LuGauge />}>
              <MaintenanceOeeImpact oeeImpact={dispatch.oeeImpact} />
            </WorkRecordStat>
            <WorkRecordStat
              title={<Trans>Planned</Trans>}
              icon={<LuCalendarClock />}
            >
              {dispatch.plannedStartTime ? (
                <span className="font-medium">
                  <DateTime value={dispatch.plannedStartTime} variant="date" />
                  {dispatch.plannedEndTime && (
                    <span className="block text-sm font-normal text-muted-foreground">
                      <Trans>
                        Until{" "}
                        <DateTime
                          value={dispatch.plannedEndTime}
                          variant="absolute"
                        />
                      </Trans>
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-muted-foreground text-sm">
                  <Trans>Not scheduled</Trans>
                </span>
              )}
            </WorkRecordStat>
          </WorkRecordStats>

          {events.length > 0 && (
            <WorkRecordSection title={<Trans>Time Entries</Trans>}>
              <WorkRecordList empty={null}>
                {events.map((event) => (
                  <WorkRecordListItem
                    key={event.id}
                    title={
                      <EmployeeAvatar employeeId={event.employeeId} size="xs" />
                    }
                    subtitle={
                      <>
                        <DateTime value={event.startTime} variant="absolute" />
                        {event.endTime && (
                          <>
                            {" – "}
                            <DateTime value={event.endTime} variant="time" />
                          </>
                        )}
                      </>
                    }
                    meta={
                      event.duration
                        ? formatDuration(event.duration)
                        : t`Active`
                    }
                  />
                ))}
              </WorkRecordList>
            </WorkRecordSection>
          )}
        </WorkRecordPane>
      </WorkRecordShell>

      {/* Add Part Modal */}
      <MaintenanceAddPartModal
        open={addPartModal.isOpen}
        dispatchId={dispatch.id}
        itemOptions={itemOptions}
        onClose={addPartModal.onClose}
      />
      <Modal
        open={confirmComplete}
        onOpenChange={(open) => {
          if (!open) setConfirmComplete(false);
        }}
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>
            <ModalTitle>{t`Complete ${dispatch.maintenanceDispatchId}?`}</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Trans>This marks the dispatch as completed.</Trans>
          </ModalBody>
          <ModalFooter>
            <Button
              variant="secondary"
              onClick={() => setConfirmComplete(false)}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button
              isLoading={isBusy}
              onClick={() => {
                submitComplete();
                setConfirmComplete(false);
              }}
            >
              <Trans>Complete</Trans>
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
