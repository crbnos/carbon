// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { useRuleViolations } from "@carbon/ee/rules";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  DatePicker,
  FormControl,
  FormLabel,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  toast,
  useMount,
  useRouteData
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { getItemReadableId } from "@carbon/utils/items";
import type { TrackedEntityAttributes } from "@carbon/utils/types";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { useNavigation, useParams } from "react-router";
import { useCompanyToday, useUser } from "~/hooks";
import { reconcileReceiptLineSerials } from "~/modules/inventory/inventory.models";
import { getReceiptTracking } from "~/modules/inventory/inventory.utils";
import type {
  Receipt,
  ReceiptLine,
  RentalReceiptLine
} from "~/modules/inventory/types";
import { useItems } from "~/stores";
import { path } from "~/utils/path";

type ReceiptPostModalProps = {
  open?: boolean;
  onClose: () => void;
};

const ReceiptPostModal = ({ open = true, onClose }: ReceiptPostModalProps) => {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalOverlay />
      <ModalContent data-testid={getTestId("dialog", "receipt.post")}>
        <ReceiptPostBody onClose={onClose} />
      </ModalContent>
    </Modal>
  );
};

const ReceiptPostBody = ({ onClose }: Omit<ReceiptPostModalProps, "open">) => {
  const { receiptId } = useParams();
  if (!receiptId) throw new Error("receiptId not found");

  const { t } = useLingui();
  const [items] = useItems();
  const routeData = useRouteData<{
    receipt: Receipt;
    receiptLines: ReceiptLine[];
    fixedAssetLines: {
      id: string;
      received: boolean;
    }[];
    rentalLines: RentalReceiptLine[];
  }>(path.to.receipt(receiptId));

  const isRental = routeData?.receipt?.sourceDocument === "Rental Agreement";
  const companyToday = useCompanyToday();
  const [postingDate, setPostingDate] = useState(companyToday);

  const navigation = useNavigation();

  const [validated, setValidated] = useState(false);
  const [validationErrors, setValidationErrors] = useState<
    {
      itemReadableId: string | null;
      receivedQuantity: number;
      receivedQuantityError: string;
    }[]
  >([]);

  const { carbon } = useCarbon();
  const {
    company: { id: companyId }
  } = useUser();

  const validateReceiptTracking = async () => {
    const errors: {
      itemReadableId: string | null;
      receivedQuantity: number;
      receivedQuantityError: string;
    }[] = [];

    if (!carbon) {
      toast.error(t`Carbon client is not available`);
      return;
    }

    const receiptLineTracking = await getReceiptTracking(
      carbon,
      receiptId,
      companyId
    );
    // A failed read is not "no serials": stop before judging the lines.
    if (receiptLineTracking.error) {
      setValidationErrors([
        {
          itemReadableId: null,
          receivedQuantity: 0,
          receivedQuantityError: t`Failed to load the receipt's serial and batch numbers. Try again.`
        }
      ]);
      return;
    }

    const hasReceiptLines = routeData?.receiptLines.some(
      (line) => (line.receivedQuantity ?? 0) > 0
    );
    const hasFaLines = (routeData?.fixedAssetLines ?? []).some(
      (line) => line.received
    );
    const hasRentalLines = (routeData?.rentalLines ?? []).some(
      (line) => line.received
    );

    if (!hasReceiptLines && !hasFaLines && !hasRentalLines) {
      setValidationErrors([
        {
          itemReadableId: null,
          receivedQuantity: 0,
          receivedQuantityError: "Receipt is empty"
        }
      ]);
    }

    routeData?.receiptLines.forEach((line: ReceiptLine) => {
      if (line.requiresBatchTracking) {
        if (line.receivedQuantity === 0) return;
        const trackedEntity = receiptLineTracking.data?.find((tracking) => {
          const attributes = tracking.attributes as TrackedEntityAttributes;
          return attributes["Receipt Line"] === line.id;
        });

        // A sales-return receipt picks an existing entity (ReturnEntityForm) —
        // the entity itself is the batch, so it counts even without a
        // readableId (mirrors the serial branch below).
        const isSalesReturn =
          routeData?.receipt?.sourceDocument === "Sales Return Order";

        if (isSalesReturn ? !trackedEntity : !trackedEntity?.readableId) {
          errors.push({
            itemReadableId: getItemReadableId(items, line.itemId) ?? null,
            receivedQuantity: line.receivedQuantity ?? 0,
            receivedQuantityError: "Batch number is required"
          });
        }
      }

      if (line.requiresSerialTracking) {
        const receivedQuantity = line.receivedQuantity ?? 0;
        if (receivedQuantity === 0) return;

        // A sales-return receipt fills its slots by picking existing tracked
        // entities (ReturnEntityForm) — the entity itself is the serial unit,
        // so an assigned entity counts even when it carries no readableId.
        const isSalesReturn =
          routeData?.receipt?.sourceDocument === "Sales Return Order";

        // post-receipt consumes one serial per index in [0, receivedQuantity);
        // extra or duplicate entities are ignored at post time. Validate that
        // every required index has a serial via the same reconciliation the
        // post route uses, rather than comparing a raw count.
        const entities = (receiptLineTracking.data ?? [])
          .filter((tracking) => {
            const attributes = tracking.attributes as TrackedEntityAttributes;
            return attributes["Receipt Line"] === line.id;
          })
          .map((tracking) => ({
            id: tracking.id,
            index: (tracking.attributes as TrackedEntityAttributes)[
              "Receipt Line Index"
            ],
            hasSerial: isSalesReturn || !!tracking.readableId
          }));

        const { missingIndexes } = reconcileReceiptLineSerials(
          entities,
          receivedQuantity
        );

        if (missingIndexes.length > 0) {
          errors.push({
            itemReadableId: getItemReadableId(items, line.itemId) ?? null,
            receivedQuantity,
            receivedQuantityError: "Serial numbers are missing"
          });
        }
      }
    });

    // A unit returned from a rental treated as a sale must say where it goes.
    (routeData?.rentalLines ?? []).forEach((line) => {
      if (
        line.received &&
        line.lessorClassification === "Sale" &&
        !line.residualDestination
      ) {
        const unitName = line.unitName;
        errors.push({
          itemReadableId: line.assetReadableId,
          receivedQuantity: 1,
          receivedQuantityError: t`Choose Return To for ${unitName}`
        });
      }
    });

    setValidationErrors(errors);
    setValidated(true);
  };

  useMount(() => {
    validateReceiptTracking();
  });

  const ruleViolations = useRuleViolations({
    action: path.to.receiptPost(receiptId),
    onSuccess: onClose,
    // A refusal is toasted; the confirm dialog over it adds nothing.
    onError: onClose
  });
  const { fetcher } = ruleViolations;

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Post Receipt</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        {isRental && (
          <FormControl className="mb-4">
            <FormLabel>
              <Trans>Returned on</Trans>
            </FormLabel>
            <DatePicker
              aria-label={t`Returned on`}
              value={parseDate(postingDate)}
              maxValue={parseDate(companyToday)}
              onChange={(d) => d && setPostingDate(d.toString())}
            />
          </FormControl>
        )}
        {validationErrors.length > 0 ? (
          <Alert variant="destructive">
            <LuTriangleAlert className="h-4 w-4" />
            <AlertTitle>
              <Trans>Missing Information</Trans>
            </AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4 mt-2 space-y-1">
                {validationErrors.map((error, index) => (
                  <li key={index} className="text-sm font-medium">
                    <span className="font-mono">{error.itemReadableId}</span>
                    <span className="text-muted-foreground ml-2">
                      {error.receivedQuantity}
                    </span>
                    <span className="block mt-0.5 text-red-500 font-normal">
                      {error.receivedQuantityError}
                    </span>
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : (
          <p className="text-sm text-muted-foreground">
            <Trans>Are you sure you want to post this receipt?</Trans>
          </p>
        )}
      </ModalBody>
      <ModalFooter>
        <HStack>
          <Button variant="solid" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const formData = new FormData();
              if (isRental) formData.set("postingDate", postingDate);
              ruleViolations.submit(formData);
            }}
          >
            <Button
              isLoading={fetcher.state !== "idle"}
              isDisabled={
                fetcher.state !== "idle" ||
                navigation.state !== "idle" ||
                !validated ||
                validationErrors.length > 0
              }
              data-testid={getTestId("action", "submit")}
              type="submit"
            >
              Post Receipt
            </Button>
          </form>
        </HStack>
      </ModalFooter>
      {ruleViolations.violationModal}
    </>
  );
};

export default ReceiptPostModal;
