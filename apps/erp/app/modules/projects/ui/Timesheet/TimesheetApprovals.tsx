// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  HStack,
  IconButton,
  LabelWithHelp,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  Table as TableBase,
  Tbody,
  Td,
  Textarea,
  Th,
  Thead,
  Tr
} from "@carbon/react";
import { weekStartOf } from "@carbon/utils/timekeeping";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuCalendarDays, LuCheck, LuX } from "react-icons/lu";
import { Link, useFetcher } from "react-router";
import { EmployeeAvatar } from "~/components";
import Empty from "~/components/Empty";
import {
  useCompanyToday,
  useDateFormatter,
  useQuantityFormatter
} from "~/hooks";
import { useDrawerItem } from "~/hooks/useDrawerItem";
import type { getTimesheetApprovals } from "~/modules/projects/projects.service";
import { path } from "~/utils/path";

type ApprovalGroup = NonNullable<
  Awaited<ReturnType<typeof getTimesheetApprovals>>["data"]
>[number];

/**
 * Submitted time, one card per employee and week (the Time tab of
 * Approvals). Approve posts the time;
 * Reject sends it back to the employee with a note.
 */
export default function TimesheetApprovals({
  groups
}: {
  groups: ApprovalGroup[];
}) {
  const { t } = useLingui();
  const rejecting = useDrawerItem<{ ids: string[]; label: string }>();

  return (
    <div className="flex w-full max-w-[80rem] flex-col gap-4 overflow-y-auto p-4 pt-2 mx-auto">
      {groups.length === 0 ? (
        <Empty
          title={t`Nothing to approve`}
          description={t`Submitted time shows here until it is approved or rejected.`}
        />
      ) : (
        groups.map((group) => (
          <ApprovalCard
            key={group.key}
            group={group}
            onReject={(ids, label) => rejecting.open({ ids, label })}
          />
        ))
      )}
      {rejecting.item && (
        <RejectModal
          open={rejecting.isOpen}
          ids={rejecting.item.ids}
          label={rejecting.item.label}
          onClose={rejecting.close}
        />
      )}
    </div>
  );
}

function ApprovalCard({
  group,
  onReject
}: {
  group: ApprovalGroup;
  onReject: (ids: string[], label: string) => void;
}) {
  const { t } = useLingui();
  const { formatDate } = useDateFormatter();
  const formatQuantity = useQuantityFormatter();
  const fetcher = useFetcher();
  const isApproving = fetcher.state !== "idle";
  const today = useCompanyToday();

  const weekEnd = parseDate(group.weekStart).add({ days: 6 }).toString();
  // The employee page navigates by weeks from this week, as My Time.
  const weekOffset =
    parseDate(group.weekStart).compare(parseDate(weekStartOf(today))) / 7;
  const weekLabel = `${formatDate(group.weekStart)} – ${formatDate(weekEnd)}`;
  const employeeName = group.employee?.fullName ?? "";
  const allIds = group.entries.map((entry) => entry.id);

  const approve = (ids: string[]) => {
    // One `ids` field per entry: a plain object would join the array into
    // one comma-separated value.
    const formData = new FormData();
    formData.append("intent", "approve");
    for (const id of ids) formData.append("ids", id);
    fetcher.submit(formData, {
      method: "post",
      action: path.to.projectTimesheetApprovals
    });
  };

  return (
    <Card>
      <HStack className="items-start justify-between">
        <CardHeader>
          <CardTitle>
            <span className="flex items-center gap-2">
              <EmployeeAvatar employeeId={group.employeeId} size="xs" />
            </span>
          </CardTitle>
          <CardDescription>
            <span className="tabular-nums">
              {weekLabel} · {formatQuantity(group.totalHours)}{" "}
              <Trans>hours</Trans>
            </span>
          </CardDescription>
        </CardHeader>
        <CardAction>
          <HStack spacing={2}>
            <Button variant="ghost" leftIcon={<LuCalendarDays />} asChild>
              <Link
                to={`${path.to.employeeTimesheet(group.employeeId)}?week=${weekOffset}`}
              >
                <Trans>Open timesheet</Trans>
              </Link>
            </Button>
            <Button
              variant="secondary"
              leftIcon={<LuX />}
              isDisabled={isApproving}
              onClick={() => onReject(allIds, `${employeeName} · ${weekLabel}`)}
            >
              <Trans>Reject all</Trans>
            </Button>
            <Button
              leftIcon={<LuCheck />}
              isLoading={isApproving}
              isDisabled={isApproving}
              onClick={() => approve(allIds)}
            >
              <Trans>Approve all</Trans>
            </Button>
          </HStack>
        </CardAction>
      </HStack>
      <CardContent>
        <div className="relative w-full overflow-x-auto rounded-md border border-border">
          <TableBase full>
            <Thead>
              <Tr>
                <Th>
                  <Trans>Date</Trans>
                </Th>
                <Th className="whitespace-nowrap">
                  <LabelWithHelp termId="charge-number" variant="inline">
                    <Trans>Charge Number</Trans>
                  </LabelWithHelp>
                </Th>
                <Th className="whitespace-nowrap">
                  <LabelWithHelp termId="labor-category" variant="inline">
                    <Trans>Labor Category</Trans>
                  </LabelWithHelp>
                </Th>
                <Th className="text-right">
                  <Trans>Hours</Trans>
                </Th>
                <Th>
                  <Trans>Note</Trans>
                </Th>
                <Th className="sticky right-0 z-10 bg-card shadow-[-1px_0_0_0_hsl(var(--border))] w-20">
                  <span className="sr-only">
                    <Trans>Actions</Trans>
                  </span>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {group.entries.map((entry) => {
                const readableId =
                  entry.element?.readableId ?? entry.project?.identifier ?? "";
                const name = entry.element?.name ?? entry.project?.name ?? "";
                // A labor transfer: a correction on another charge number.
                const original = entry.correctionOf;
                const isTransfer =
                  !!original &&
                  (original.projectId !== entry.projectId ||
                    original.projectElementId !== entry.projectElementId);
                const fromReadableId =
                  original?.element?.readableId ??
                  original?.project?.identifier ??
                  "";
                const label = `${employeeName} · ${readableId} · ${formatDate(entry.entryDate)}`;
                return (
                  <Tr key={entry.id}>
                    <Td className="whitespace-nowrap tabular-nums">
                      {formatDate(entry.entryDate)}
                    </Td>
                    <Td>
                      <div className="flex max-w-[22rem] flex-col">
                        <div className="flex min-w-0 items-center gap-2">
                          {isTransfer && (
                            <Badge variant="secondary" className="shrink-0">
                              <Trans>Transfer</Trans>
                            </Badge>
                          )}
                          <span className="shrink-0 whitespace-nowrap font-mono text-xs text-muted-foreground">
                            {readableId}
                          </span>
                          <span className="truncate">{name}</span>
                        </div>
                        {isTransfer && (
                          <span className="truncate text-xs text-muted-foreground">
                            <Trans>
                              from{" "}
                              <span className="font-mono">
                                {fromReadableId}
                              </span>
                            </Trans>
                          </span>
                        )}
                      </div>
                    </Td>
                    <Td className="whitespace-nowrap">
                      {entry.laborCategory?.name ?? "—"}
                    </Td>
                    <Td className="text-right tabular-nums">
                      {formatQuantity(Number(entry.hours))}
                    </Td>
                    <Td>
                      <span className="line-clamp-1 max-w-[16rem] text-muted-foreground">
                        {entry.correctionReason
                          ? t`Correction: ${entry.correctionReason}`
                          : (entry.note ?? "")}
                      </span>
                    </Td>
                    <Td className="sticky right-0 z-10 bg-card shadow-[-1px_0_0_0_hsl(var(--border))]">
                      <HStack spacing={1} className="justify-end">
                        <IconButton
                          aria-label={t`Approve`}
                          icon={<LuCheck />}
                          variant="ghost"
                          size="sm"
                          isDisabled={isApproving}
                          onClick={() => approve([entry.id])}
                        />
                        <IconButton
                          aria-label={t`Reject`}
                          icon={<LuX />}
                          variant="ghost"
                          size="sm"
                          isDisabled={isApproving}
                          onClick={() => onReject([entry.id], label)}
                        />
                      </HStack>
                    </Td>
                  </Tr>
                );
              })}
            </Tbody>
          </TableBase>
        </div>
      </CardContent>
    </Card>
  );
}

type RejectModalProps = {
  open?: boolean;
  ids: string[];
  label: string;
  onClose: () => void;
};

function RejectModal({ open = true, onClose, ...props }: RejectModalProps) {
  return (
    <Modal open={open} onOpenChange={(open) => !open && onClose()}>
      <ModalOverlay />
      <ModalContent>
        <RejectBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
}

function RejectBody({ ids, label, onClose }: Omit<RejectModalProps, "open">) {
  const { t } = useLingui();
  const fetcher = useAction<{ success: boolean }>({ onSuccess: onClose });
  const [note, setNote] = useState("");
  const isSubmitting = fetcher.state !== "idle";

  return (
    <fetcher.Form method="post" action={path.to.projectTimesheetApprovals}>
      <ModalHeader>
        <ModalTitle>
          <Trans>Reject Time</Trans>
        </ModalTitle>
        <ModalDescription>{label}</ModalDescription>
      </ModalHeader>
      <ModalBody>
        <input type="hidden" name="intent" value="reject" />
        {ids.map((id) => (
          <input key={id} type="hidden" name="ids" value={id} />
        ))}
        <Textarea
          name="note"
          aria-label={t`Note`}
          placeholder={t`Tell the employee what to fix`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          autoFocus
        />
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="submit"
          variant="destructive"
          isDisabled={!note.trim() || isSubmitting}
          isLoading={isSubmitting}
        >
          <Trans>Reject</Trans>
        </Button>
      </ModalFooter>
    </fetcher.Form>
  );
}
