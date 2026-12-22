// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  toast,
  useDisclosure,
  VStack
} from "@carbon/react";
import { formatDateTime } from "@carbon/utils/date";
import { SCALE_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale, useNumberFormatter } from "@react-aria/i18n";
import { nanoid } from "nanoid";
import { useState } from "react";
import { EmployeeAvatar } from "~/components";
import {
  Hidden,
  Input,
  Number,
  Select,
  Submit,
  TextArea
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import { useDrawerItem } from "~/hooks/useDrawerItem";
import type { getUnitTraceability } from "~/modules/inventory/inventory.service";
import { traceabilityCorrectionValidator } from "~/modules/production/production.models";

type Traceability = Awaited<ReturnType<typeof getUnitTraceability>>;
type Line = Traceability["lines"][number];
type TraceEvent = Traceability["events"][number];

/** The parts recorded into one serial unit, and the two ways to correct them. */
export default function UnitTraceability({
  traceability: { unit, lines, events }
}: {
  traceability: Traceability;
}) {
  const moving = useDrawerItem<TraceEvent>();
  const linking = useDisclosure();
  const canCorrect = usePermissions().has(
    Permissions.Production.TraceabilityCorrections.Edit
  );
  const { locale } = useLocale();
  const formatter = useNumberFormatter(SCALE_FORMAT);
  const lineById = new Map(lines.map((line) => [line.id, line]));
  const linesByItem = Map.groupBy(lines, (line) => line.itemId);

  /** The lines a record can move to: the same item, drawn from stock or made
   *  as its own is. Its own can be deleted, and is then any line of the part. */
  const targets = (event: TraceEvent) => {
    if (!event.materialId) return [];
    const line = lineById.get(event.materialId);
    return (linesByItem.get(line?.itemId ?? event.itemId) ?? []).filter(
      ({ id, methodType }) =>
        id !== event.materialId &&
        (!line ||
          (methodType === "Make to Order") ===
            (line.methodType === "Make to Order"))
    );
  };

  return (
    <VStack spacing={4} className="p-4">
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <CardTitle>
              <Trans>Traceability of {unit.readableId ?? unit.id}</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Correct which parts are recorded in this unit. Corrections are
                added to its history with your name and reason. Nothing is
                erased.
              </Trans>
            </CardDescription>
          </div>
          <Button
            isDisabled={!canCorrect || lines.length === 0}
            onClick={linking.onOpen}
          >
            <Trans>Link part</Trans>
          </Button>
        </CardHeader>
        <CardContent>
          <Table>
            <Thead>
              <Tr>
                <Th>
                  <Trans>Material</Trans>
                </Th>
                <Th>
                  <Trans>Operation</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Issued</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Required</Trans>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {lines.map((line) => (
                <Tr key={line.id}>
                  <Td>{line.itemReadableId}</Td>
                  <Td>{line.operation}</Td>
                  <Td className="text-right tabular-nums">
                    {formatter.format(line.quantityIssued)}
                  </Td>
                  <Td className="text-right tabular-nums">
                    {formatter.format(line.quantity)}
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <Trans>History</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <Trans>No parts are recorded in this unit.</Trans>
            </p>
          ) : (
            <Table className="[&_td]:px-3 [&_th]:px-3">
              <Thead>
                <Tr>
                  <Th>
                    <Trans>Part</Trans>
                  </Th>
                  <Th>
                    <Trans>Event</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>Quantity</Trans>
                  </Th>
                  <Th>
                    <Trans>Material</Trans>
                  </Th>
                  <Th>
                    <Trans>Recorded</Trans>
                  </Th>
                  <Th />
                </Tr>
              </Thead>
              <Tbody>
                {events.map((event) => {
                  const line = event.materialId
                    ? lineById.get(event.materialId)
                    : undefined;
                  return (
                    <Tr
                      key={`${event.trackedActivityId}:${event.trackedEntityId}`}
                    >
                      <Td className="whitespace-nowrap">
                        {event.readableId ?? event.trackedEntityId}
                      </Td>
                      <Td>
                        <Badge
                          variant={
                            event.type === "Consume" ? "green" : "secondary"
                          }
                        >
                          {event.type === "Consume" ? (
                            <Trans>Consumed</Trans>
                          ) : (
                            <Trans>Returned</Trans>
                          )}
                        </Badge>
                      </Td>
                      <Td className="text-right tabular-nums">
                        {formatter.format(event.quantity)}
                      </Td>
                      <Td>
                        {line && (
                          <>
                            <div className="whitespace-nowrap">
                              {line.itemReadableId}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {line.operation}
                            </div>
                          </>
                        )}
                      </Td>
                      <Td>
                        <VStack spacing={1} className="py-2">
                          <EmployeeAvatar employeeId={event.createdBy} />
                          <span className="text-xs text-muted-foreground whitespace-nowrap">
                            {formatDateTime(event.recordedAt, locale)}
                          </span>
                          {event.reason && (
                            <span className="text-xs">
                              <Trans>Correction: {event.reason}</Trans>
                            </span>
                          )}
                        </VStack>
                      </Td>
                      <Td className="text-right">
                        {canCorrect &&
                          event.correctable &&
                          targets(event).length > 0 && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => moving.open(event)}
                            >
                              <Trans>Change line</Trans>
                            </Button>
                          )}
                      </Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Modal
        open={linking.isOpen}
        onOpenChange={(open) => !open && linking.onClose()}
      >
        <ModalContent>
          <LinkPartForm lines={lines} onClose={linking.onClose} />
        </ModalContent>
      </Modal>
      <Modal
        open={moving.isOpen}
        onOpenChange={(open) => !open && moving.close()}
      >
        <ModalContent>
          {moving.item && (
            <ReassignForm
              event={moving.item}
              lines={targets(moving.item)}
              onClose={moving.close}
            />
          )}
        </ModalContent>
      </Modal>
    </VStack>
  );
}

function LineLabel({ line }: { line: Line }) {
  const formatter = useNumberFormatter(SCALE_FORMAT);
  const issued = formatter.format(line.quantityIssued);
  const required = formatter.format(line.quantity);
  return (
    <span>
      {[line.itemReadableId, line.operation].filter(Boolean).join(" · ")}{" "}
      <span className="text-muted-foreground">
        <Trans>
          ({issued} of {required} issued)
        </Trans>
      </span>
    </span>
  );
}

const lineOptions = (lines: Line[]) =>
  lines.map((line) => ({ value: line.id, label: <LineLabel line={line} /> }));

function LinkPartForm({
  lines,
  onClose
}: {
  lines: Line[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  // One per opened form: a second submit of it links the part once.
  const [idempotencyKey] = useState(() => nanoid());
  const link = useAction({
    onSuccess: () => {
      toast.success(t`Part linked`);
      onClose();
    }
  });
  return (
    <ValidatedForm
      method="post"
      validator={traceabilityCorrectionValidator}
      fetcher={link}
      defaultValues={{ intent: "link", quantity: 1 }}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Link part</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            The part is taken from stock and recorded as consumed in this unit.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <Hidden name="intent" />
        <Hidden name="idempotencyKey" value={idempotencyKey} />
        <VStack spacing={4}>
          <Input name="part" label={t`Lot or serial number`} autoFocus />
          <Select
            name="materialId"
            label={t`Material`}
            options={lineOptions(lines)}
          />
          <Number name="quantity" label={t`Quantity`} minValue={0} />
          <TextArea name="reason" label={t`Reason`} />
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Submit withBlocker={false}>
          <Trans>Link part</Trans>
        </Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}

function ReassignForm({
  event,
  lines,
  onClose
}: {
  event: TraceEvent;
  lines: Line[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const reassign = useAction({
    onSuccess: () => {
      toast.success(t`Line changed`);
      onClose();
    }
  });
  const part = event.readableId ?? event.trackedEntityId;
  return (
    <ValidatedForm
      method="post"
      validator={traceabilityCorrectionValidator}
      fetcher={reassign}
      defaultValues={{
        intent: "reassign",
        trackedActivityId: event.trackedActivityId,
        trackedEntityId: event.trackedEntityId,
        // The only other line of the item, when there is one.
        materialId: lines.length === 1 ? lines[0]?.id : undefined
      }}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Change line of {part}</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            Both lines' issued quantities change. Stock and cost do not.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <Hidden name="intent" />
        <Hidden name="trackedActivityId" />
        <Hidden name="trackedEntityId" />
        <VStack spacing={4}>
          <Select
            name="materialId"
            label={t`Material`}
            options={lineOptions(lines)}
          />
          <TextArea name="reason" label={t`Reason`} />
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Submit withBlocker={false}>
          <Trans>Change line</Trans>
        </Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}
