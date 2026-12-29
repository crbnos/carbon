// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  DatePicker,
  FormControl,
  FormHelperText,
  FormLabel,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { CalendarDate } from "@internationalized/date";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import type { SalesOrder } from "~/modules/sales/types";
import { useSalesOrder } from "./useSalesOrder";

type ShipDueByModalProps = {
  open: boolean;
  salesOrder: Pick<SalesOrder, "id" | "salesOrderId">;
  /** The loader's default (`shipDueBy`), `YYYY-MM-DD`. */
  defaultDueBy: string | null;
  onClose: () => void;
};

/**
 * Ships a scheduled sales order: the shipment holds only the deliveries due by
 * the chosen date. The server applies the same rule and its own default when
 * no date is sent, so this only picks the date.
 */
const ShipDueByModal = ({ open, onClose, ...props }: ShipDueByModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) onClose();
    }}
  >
    <ModalContent>
      <ShipDueByBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

const ShipDueByBody = ({
  salesOrder,
  defaultDueBy,
  onClose
}: Omit<ShipDueByModalProps, "open">) => {
  const { t } = useLingui();
  const { ship } = useSalesOrder();
  const fieldId = useId();
  const [dueBy, setDueBy] = useState<CalendarDate | null>(() =>
    defaultDueBy ? parseDate(defaultDueBy) : null
  );

  return (
    <>
      <ModalHeader>
        <ModalTitle>{t`Ship ${salesOrder.salesOrderId}`}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <FormControl id={fieldId} data-testid={getTestId("field", "dueBy")}>
          <FormLabel>
            <Trans>Ship deliveries due by</Trans>
          </FormLabel>
          <DatePicker
            aria-label={t`Ship deliveries due by`}
            closeOnSelect
            value={dueBy}
            onChange={setDueBy}
          />
          <FormHelperText>
            <Trans>
              Deliveries due later stay on the order. Past-due deliveries are
              always included.
            </Trans>
          </FormHelperText>
        </FormControl>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          data-testid={getTestId("action", "submit")}
          isDisabled={!dueBy}
          onClick={() => {
            if (!dueBy) return;
            ship(salesOrder, dueBy.toString());
            onClose();
          }}
        >
          <Trans>Ship</Trans>
        </Button>
      </ModalFooter>
    </>
  );
};

export default ShipDueByModal;
