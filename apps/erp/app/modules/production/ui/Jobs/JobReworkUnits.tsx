// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  HStack,
  IconButton,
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
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { LuTrash2 } from "react-icons/lu";
import { useFetcher } from "react-router";
import { Hidden, Number, Submit } from "~/components/Form";
import { useQuantityFormatter } from "~/hooks";
import {
  jobReworkUnitsValidator,
  scrapReworkUnitValidator
} from "~/modules/production/production.models";
import { path } from "~/utils/path";
import type { ItemTrackingType } from "./ReworkUnitsInput";
import ReworkUnitsInput from "./ReworkUnitsInput";

export type JobReworkUnit = {
  id: string;
  trackedEntityId: string | null;
  locationId: string;
  storageUnitId: string | null;
  quantity: number;
  quantityIssued: number;
  quantityReceived: number;
  quantityScrapped: number;
  nonConformanceItemId: string | null;
  salesReturnOrderLineId: string | null;
  trackedEntity: { readableId: string | null } | null;
  storageUnit: { name: string } | null;
};

type JobReworkUnitsProps = {
  jobId: string;
  itemId: string;
  locationId: string;
  trackingType: ItemTrackingType | null;
  status: string;
  units: JobReworkUnit[];
  canEdit: boolean;
};

/** What the job still holds of a unit: issued, less received and scrapped. */
const held = (unit: JobReworkUnit) =>
  unit.quantityIssued - unit.quantityReceived - unit.quantityScrapped;

/**
 * The units a rework job takes from stock. They change until the job is
 * released; after that, a unit whose rework failed is scrapped from here.
 */
const JobReworkUnits = ({
  jobId,
  itemId,
  locationId,
  trackingType,
  status,
  units,
  canEdit
}: JobReworkUnitsProps) => {
  const { t } = useLingui();
  const formatQuantity = useQuantityFormatter();
  const [isEditing, setIsEditing] = useState(false);
  // Each opening starts from the saved units.
  const [editKey, setEditKey] = useState(0);
  // The unit stays set while its dialog closes.
  const [scrapUnit, setScrapUnit] = useState<JobReworkUnit | null>(null);
  const [isScrapping, setIsScrapping] = useState(false);

  const isPlanning = status === "Draft" || status === "Planned";
  const isRunning = ["Ready", "In Progress", "Paused"].includes(status);

  return (
    <Card>
      <HStack className="justify-between items-start">
        <CardHeader className="min-w-0">
          <CardTitle>
            <Trans>Units to rework</Trans>
          </CardTitle>
        </CardHeader>
        {isPlanning && (
          <CardAction>
            <Button
              variant="secondary"
              leftIcon={<EditIcon />}
              isDisabled={!canEdit}
              onClick={() => {
                setEditKey((key) => key + 1);
                setIsEditing(true);
              }}
            >
              <Trans>Edit units</Trans>
            </Button>
          </CardAction>
        )}
      </HStack>
      <CardContent>
        <Table>
          <Thead>
            <Tr>
              <Th>
                {trackingType === "Serial" || trackingType === "Batch" ? (
                  <Trans>Serial or lot</Trans>
                ) : (
                  <Trans>Unit</Trans>
                )}
              </Th>
              <Th>
                <Trans>Storage unit</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Quantity</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Issued</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Received</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Scrapped</Trans>
              </Th>
              {isRunning && <Th className="w-10" />}
            </Tr>
          </Thead>
          <Tbody>
            {units.map((unit) => (
              <Tr key={unit.id}>
                <Td className="whitespace-nowrap font-medium">
                  {unit.trackedEntity?.readableId ?? "—"}
                </Td>
                <Td>{unit.storageUnit?.name ?? "—"}</Td>
                <Td className="text-right tabular-nums">
                  {formatQuantity(unit.quantity)}
                </Td>
                <Td className="text-right tabular-nums">
                  {formatQuantity(unit.quantityIssued)}
                </Td>
                <Td className="text-right tabular-nums">
                  {formatQuantity(unit.quantityReceived)}
                </Td>
                <Td className="text-right tabular-nums">
                  {formatQuantity(unit.quantityScrapped)}
                </Td>
                {isRunning && (
                  <Td>
                    {held(unit) > 0 && (
                      <IconButton
                        aria-label={t`Scrap`}
                        icon={<LuTrash2 />}
                        variant="ghost"
                        size="sm"
                        isDisabled={!canEdit}
                        onClick={() => {
                          setScrapUnit(unit);
                          setIsScrapping(true);
                        }}
                      />
                    )}
                  </Td>
                )}
              </Tr>
            ))}
          </Tbody>
        </Table>
      </CardContent>
      <EditReworkUnitsModal
        key={editKey}
        open={isEditing}
        jobId={jobId}
        itemId={itemId}
        locationId={locationId}
        trackingType={trackingType}
        units={units}
        onClose={() => setIsEditing(false)}
      />
      <ScrapReworkUnitModal
        key={scrapUnit?.id ?? "none"}
        open={isScrapping}
        jobId={jobId}
        unit={scrapUnit}
        isSerial={trackingType === "Serial"}
        onClose={() => setIsScrapping(false)}
      />
    </Card>
  );
};

function EditReworkUnitsModal({
  open,
  jobId,
  itemId,
  locationId,
  trackingType,
  units,
  onClose
}: {
  jobId: string;
  itemId: string;
  locationId: string;
  trackingType: ItemTrackingType | null;
  units: JobReworkUnit[];
  open: boolean;
  onClose: () => void;
}) {
  const fetcher = useFetcher<{ success?: boolean }>();
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.success) onClose();
  }, [fetcher.state, fetcher.data, onClose]);

  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="large">
        <ValidatedForm
          method="post"
          action={path.to.jobReworkUnits(jobId)}
          validator={jobReworkUnitsValidator}
          fetcher={fetcher}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Edit units</Trans>
            </ModalTitle>
            <ModalDescription>
              <Trans>The job's quantity becomes the units' total</Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <ReworkUnitsInput
              jobId={jobId}
              itemId={itemId}
              locationId={locationId}
              trackingType={trackingType}
              prefilled={units.map((unit) => ({
                trackedEntityId: unit.trackedEntityId ?? undefined,
                storageUnitId: unit.storageUnitId ?? undefined,
                quantity: unit.quantity,
                nonConformanceItemId: unit.nonConformanceItemId ?? undefined,
                salesReturnOrderLineId: unit.salesReturnOrderLineId ?? undefined
              }))}
              onTotalChange={() => {}}
            />
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit>
              <Trans>Save</Trans>
            </Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

function ScrapReworkUnitModal({
  open,
  jobId,
  unit,
  isSerial,
  onClose
}: {
  open: boolean;
  jobId: string;
  unit: JobReworkUnit | null;
  isSerial: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher<{ success?: boolean }>();
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.success) onClose();
  }, [fetcher.state, fetcher.data, onClose]);

  const name = unit?.trackedEntity?.readableId ?? unit?.storageUnit?.name ?? "";
  const holds = unit ? held(unit) : 0;

  return (
    <Modal open={open && !!unit} onOpenChange={(next) => !next && onClose()}>
      <ModalContent>
        <ValidatedForm
          method="post"
          action={path.to.jobReworkUnitScrap(jobId, unit?.id ?? "")}
          validator={scrapReworkUnitValidator}
          defaultValues={{ quantity: holds }}
          fetcher={fetcher}
        >
          <ModalHeader>
            <ModalTitle>{t`Scrap ${name}`}</ModalTitle>
            <ModalDescription>
              <Trans>
                The rework failed: the unit leaves the job as scrap, and its
                cost moves from the job to scrap
              </Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            {/* A serial is one unit: there is no quantity to choose. */}
            {isSerial ? (
              <Hidden name="quantity" value={holds} />
            ) : (
              <Number
                name="quantity"
                label={t`Quantity`}
                minValue={0}
                maxValue={holds}
              />
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit variant="destructive">
              <Trans>Scrap</Trans>
            </Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

export default JobReworkUnits;
