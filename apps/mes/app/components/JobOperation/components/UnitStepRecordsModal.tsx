// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getDocumentType } from "@carbon/files";
import { useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner
} from "@carbon/react";
import { ProcedureStepTypeIcon } from "@carbon/shop-floor/ui";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuPaperclip } from "react-icons/lu";
import { DateTime } from "#/components";
import EmployeeAvatar from "#/components/EmployeeAvatar";
import type { loader as unitStepRecordsLoader } from "#/routes/api+/unit-step-records";
import type { UnitStepRecords } from "#/services/types";
import { getPrivateUrl, path } from "#/utils/path";
import { PhotoThumbnails } from "./PhotoSequence";
import { StepRecordValue } from "./Step";

type RecordedStep = UnitStepRecords["jobOperationStep"][number];

/** Read-only: every step recorded for one serial unit, at any operation. */
export function UnitStepRecordsModal({
  operationId,
  unit,
  open,
  onClose
}: {
  operationId: string;
  unit: { id: string; readableId?: string | null };
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <ModalContent size="large">
        <ModalHeader>
          <ModalTitle>
            <Trans>Step Records</Trans>
          </ModalTitle>
          <ModalDescription>{unit.readableId || unit.id}</ModalDescription>
        </ModalHeader>
        <ModalBody>
          <UnitStepRecordsBody operationId={operationId} unitId={unit.id} />
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" size="lg" onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function UnitStepRecordsBody({
  operationId,
  unitId
}: {
  operationId: string;
  unitId: string;
}) {
  const { t } = useLingui();
  const query = useLoaderQuery<typeof unitStepRecordsLoader>(
    path.to.api.unitStepRecords(operationId, unitId),
    // A record made at another station marks nothing stale on this one.
    { refetchOnMount: "always" }
  );

  if (query.isError) {
    return (
      <p className="py-8 text-center text-sm text-destructive">
        <Trans>
          Failed to load the step records. Close this and try again.
        </Trans>
      </p>
    );
  }
  if (!query.data) {
    return (
      <div className="flex justify-center py-8">
        <Spinner className="size-6" aria-label={t`Loading...`} />
      </div>
    );
  }
  if (query.data.operations.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        <Trans>No steps recorded for this serial number</Trans>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      {query.data.operations.map((operation) => (
        <section key={operation.id} className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-muted-foreground">
            {operation.description || operation.process?.name}
          </h3>
          <ul className="divide-y rounded-lg border">
            {operation.jobOperationStep.flatMap((step) =>
              step.jobOperationStepRecord.map((record) => (
                <StepRecordItem key={record.id} step={step} record={record} />
              ))
            )}
          </ul>
        </section>
      ))}
    </div>
  );
}

function StepRecordItem({
  step,
  record
}: {
  step: RecordedStep;
  record: RecordedStep["jobOperationStepRecord"][number];
}) {
  const photos = [...record.jobOperationStepRecordFile];
  const file = step.type === "File" ? record.value : null;
  if (file && getDocumentType(file) === "Image") {
    photos.push({ id: record.id, path: file, label: step.name, sortOrder: 0 });
  }
  // "Complete all steps" records a step without capturing its value.
  const isBlank =
    step.type !== "Task" &&
    photos.length === 0 &&
    record.value === null &&
    record.numericValue === null &&
    record.booleanValue === null &&
    record.userValue === null;

  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <span className="flex min-w-0 items-start gap-2">
          <span className="flex h-6 items-center">
            <ProcedureStepTypeIcon type={step.type} />
          </span>
          <span className="text-base/6 font-medium">{step.name}</span>
        </span>
        <div className="min-w-0 break-words font-medium">
          {isBlank ? (
            <span className="text-sm text-muted-foreground">
              <Trans>No value recorded</Trans>
            </span>
          ) : (
            <StepRecordValue step={step} record={record} />
          )}
          {step.type === "Inspection" && record.booleanValue !== null && (
            <Badge variant={record.booleanValue ? "green" : "red"}>
              {record.booleanValue ? <Trans>Pass</Trans> : <Trans>Fail</Trans>}
            </Badge>
          )}
          {file && photos.length === 0 && (
            <a
              href={getPrivateUrl(file)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 text-sm underline-offset-4 hover:underline"
            >
              <LuPaperclip className="size-4 text-muted-foreground" />
              <Trans>View file</Trans>
            </a>
          )}
        </div>
      </div>
      {photos.length > 0 && <PhotoThumbnails files={photos} />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <EmployeeAvatar employeeId={record.createdBy} />
        {/* A re-record names its own author and keeps the first createdAt. */}
        <DateTime
          value={record.updatedAt ?? record.createdAt}
          variant="absolute"
        />
      </div>
    </li>
  );
}
