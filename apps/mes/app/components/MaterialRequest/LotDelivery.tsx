// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MaterialRequestDelivery } from "@carbon/database/material-request";
import { Hidden, NumberControlled, ValidatedForm } from "@carbon/form";
import type { useAction } from "@carbon/query";
import {
  Button,
  IconButton,
  ModalBody,
  toast,
  useKeyboardWedge,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { LuScanLine, LuX } from "react-icons/lu";
import type {
  MaterialRequestForDelivery,
  MaterialRequestLot
} from "#/services/material-request.service";
import { materialRequestDeliveryValidator } from "#/services/models";
import {
  addScannedLot,
  canDeliverLots,
  matchScannedLot,
  type ScannedLot,
  scannedTotal
} from "#/utils/materialRequestDelivery";
import { path } from "#/utils/path";
import { DeliveryFooter, ExtraPartNotice } from "./DeliveryParts";
import type { MaterialRequestTarget, Result } from "./dialog";

/**
 * A serial or batch part's delivery: the feeder scans the label of each lot
 * they take, and delivering issues those lots into the request's unit, as a
 * station scan would. Every bin and its lots stay listed, so a lot whose label
 * will not scan is tapped instead.
 */
export function LotDelivery({
  target,
  request,
  lots,
  delivery,
  job,
  what,
  fetcher,
  onClose
}: {
  target: MaterialRequestTarget;
  request: MaterialRequestForDelivery;
  lots: MaterialRequestLot[];
  delivery: MaterialRequestDelivery;
  job: string;
  what: string;
  fetcher: ReturnType<typeof useAction<Result>>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const serial = request.item?.itemTrackingType === "Serial";
  const requested = request.quantity ?? null;
  const unit = request.item?.unitOfMeasureCode ?? "";
  const [scanned, setScanned] = useState<ScannedLot[]>([]);
  // One delivery attempt per open dialog: pressing Deliver again after a lost
  // response repeats it, and the server answers with what it already did.
  const [attemptId] = useState(() => crypto.randomUUID());
  // A lot split across bins is drawn from where it holds the most, as the
  // posting draws it: the first row is that one.
  const lotById = useMemo(() => {
    const byId = new Map<string, MaterialRequestLot>();
    for (const lot of lots) {
      const held = byId.get(lot.trackedEntityId);
      if (!held || lot.quantity > held.quantity) {
        byId.set(lot.trackedEntityId, lot);
      }
    }
    return byId;
  }, [lots]);

  const take = (lot: MaterialRequestLot) => {
    const next = addScannedLot({ scanned, lot, serial, requested });
    if (next.refusal === null) {
      setScanned(next.scanned);
    } else if (next.refusal === "taken") {
      const name = lot.readableId ?? t`That lot`;
      toast.error(t`${name} is already taken`);
    } else {
      toast.error(t`That is all that was asked for`);
    }
  };

  useKeyboardWedge({
    active: lots.length > 0,
    inTextFields: true,
    test: (input) => matchScannedLot(lots, input) !== null,
    callback: (input) => {
      const lot = matchScannedLot(lots, input);
      if (lot) take(lotById.get(lot.trackedEntityId) ?? lot);
    },
    onUnrecognized: () =>
      toast.error(
        t`That label is not a serial or batch of this part in a warehouse bin here`
      )
  });

  const formId = `deliver-${target.id}`;
  const total = scannedTotal(scanned);

  return (
    <>
      <ModalBody>
        <VStack spacing={4}>
          {delivery === "extra" && <ExtraPartNotice job={job} what={what} />}
          {lots.length === 0 ? (
            <p className="text-sm text-destructive">
              <Trans>
                No serial or batch of this part is in a warehouse bin here.
              </Trans>
            </p>
          ) : scanned.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <LuScanLine aria-hidden className="size-4" />
              {serial ? (
                <Trans>Scan the serial label of each one you take</Trans>
              ) : (
                <Trans>Scan the batch label of each lot you take</Trans>
              )}
            </p>
          ) : null}
          <ValidatedForm
            id={formId}
            method="post"
            action={path.to.lineFeedResolve(target.id)}
            validator={materialRequestDeliveryValidator}
            fetcher={fetcher}
            className="w-full"
          >
            <Hidden name="attemptId" value={attemptId} />
            <Hidden
              name="lotSerials"
              value={JSON.stringify(
                Object.fromEntries(
                  scanned.flatMap((taken) => {
                    const readableId = lotById.get(
                      taken.trackedEntityId
                    )?.readableId;
                    return readableId
                      ? [[taken.trackedEntityId, readableId]]
                      : [];
                  })
                )
              )}
            />
            <ul aria-label={t`Taken`} className="flex w-full flex-col gap-2">
              {scanned.map((taken) => {
                const lot = lotById.get(taken.trackedEntityId);
                const name = lot?.readableId ?? taken.trackedEntityId;
                return (
                  <li
                    key={taken.trackedEntityId}
                    className="flex items-center gap-3 rounded-lg border p-3"
                  >
                    <Hidden
                      name="lots"
                      value={`${taken.trackedEntityId}:${taken.quantity}`}
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{name}</span>
                      <span className="text-sm text-muted-foreground">
                        {lot?.storageUnitName}
                      </span>
                    </span>
                    {serial ? (
                      <span className="tabular-nums text-sm text-muted-foreground">
                        1 {unit}
                      </span>
                    ) : (
                      <div className="w-36">
                        <NumberControlled
                          name={`quantity-${taken.trackedEntityId}`}
                          label={
                            unit ? `${t`Quantity`} (${unit})` : t`Quantity`
                          }
                          value={taken.quantity}
                          onChange={(quantity) =>
                            setScanned((current) =>
                              current.map((s) =>
                                s.trackedEntityId === taken.trackedEntityId
                                  ? { ...s, quantity: quantity ?? 0 }
                                  : s
                              )
                            )
                          }
                          minValue={0}
                          maxValue={lot?.quantity}
                          isOptional={false}
                        />
                      </div>
                    )}
                    <IconButton
                      variant="ghost"
                      icon={<LuX />}
                      aria-label={t`Remove ${name}`}
                      onClick={() =>
                        setScanned((current) =>
                          current.filter(
                            (s) => s.trackedEntityId !== taken.trackedEntityId
                          )
                        )
                      }
                    />
                  </li>
                );
              })}
            </ul>
          </ValidatedForm>
          {scanned.length > 0 && (
            <p className="tabular-nums text-sm text-muted-foreground">
              {requested === null ? (
                <Trans>
                  Taking {total} {unit}
                </Trans>
              ) : (
                <Trans>
                  Taking {total} of {requested} {unit}
                </Trans>
              )}
            </p>
          )}
          {lots.length > 0 && (
            <LotsByBin lots={lots} unit={unit} taken={scanned} onTake={take} />
          )}
        </VStack>
      </ModalBody>
      <DeliveryFooter
        formId={formId}
        materialRequestId={target.id}
        draws
        isPending={fetcher.isPending}
        isReady={canDeliverLots(scanned, requested)}
        onClose={onClose}
      />
    </>
  );
}

/**
 * Each bin holding the part, with how much of it the bin holds, and the lots in
 * it not yet taken: tapping one takes it, as scanning its label would. Bins come
 * in the order of their first lot, so the one to use first leads.
 */
function LotsByBin({
  lots,
  unit,
  taken,
  onTake
}: {
  lots: MaterialRequestLot[];
  unit: string;
  taken: ScannedLot[];
  onTake: (lot: MaterialRequestLot) => void;
}) {
  const { t } = useLingui();
  const bins = useMemo(() => {
    const byBin = new Map<
      string,
      { name: string; quantity: number; lots: MaterialRequestLot[] }
    >();
    for (const lot of lots) {
      const bin = byBin.get(lot.storageUnitId);
      if (bin) {
        bin.quantity += lot.quantity;
        bin.lots.push(lot);
      } else {
        byBin.set(lot.storageUnitId, {
          name: lot.storageUnitName,
          quantity: lot.quantity,
          lots: [lot]
        });
      }
    }
    return [...byBin.entries()];
  }, [lots]);
  const takenIds = new Set(taken.map((lot) => lot.trackedEntityId));

  return (
    <VStack spacing={4}>
      {bins.map(([storageUnitId, bin]) => {
        const binName = bin.name;
        const open = bin.lots.filter(
          (lot) => !takenIds.has(lot.trackedEntityId)
        );
        return (
          <section key={storageUnitId} className="w-full">
            <h3 className="mb-2 flex items-baseline justify-between gap-6 text-sm">
              <span className="truncate font-medium">{bin.name}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {bin.quantity} {unit}
              </span>
            </h3>
            {open.length > 0 && (
              <ul
                aria-label={t`Serials and batches in ${binName}`}
                className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3"
              >
                {open.map((lot) => (
                  <li key={lot.trackedEntityId}>
                    <Button
                      variant="secondary"
                      size="lg"
                      className="w-full justify-between gap-6"
                      onClick={() => onTake(lot)}
                    >
                      <span className="truncate">
                        {lot.readableId ?? lot.trackedEntityId}
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {lot.quantity} {unit}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </VStack>
  );
}
